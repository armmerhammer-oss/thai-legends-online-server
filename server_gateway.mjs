import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const PORT = Number(process.env.PORT || 10000);
const HOST = process.env.HOST || "0.0.0.0";
const GODOT_WS_PORT = Number(process.env.GODOT_WS_PORT || 24565);
const GODOT_BIN = process.env.GODOT_BIN || "";
const GODOT_PCK = process.env.GODOT_PCK || "";
const WEB_DIR = path.resolve(
  process.env.WEB_DIR || path.join(process.cwd(), "ThaiLegendsOnline_Web")
);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), "data"));
const ACCOUNTS_PATH = path.join(DATA_DIR, "accounts.json");
const SECRET_KEY_PATH = path.join(DATA_DIR, "secret.key");
const ENABLE_GAME_SPAWN = process.env.SPAWN_GODOT_SERVER !== "0" && Boolean(GODOT_BIN);
const GOOGLE_CLIENT_ID = String(process.env.GOOGLE_CLIENT_ID || "").trim();
const GOOGLE_CLIENT_SECRET = String(process.env.GOOGLE_CLIENT_SECRET || "").trim();
const REQUIRE_ADMIN_APPROVAL = process.env.REQUIRE_ADMIN_APPROVAL === "1";
const ADMIN_KEY = String(process.env.ADMIN_KEY || "thai-legends-admin-2026");

const pendingGoogleAuth = new Map();
const GOOGLE_STATE_RE = /^[a-zA-Z0-9_-]{12,64}$/;

function prunePendingGoogleAuth() {
  const now = Date.now();
  for (const [k, v] of pendingGoogleAuth.entries()) {
    if (!v || now > Number(v.expiresAt || 0)) {
      pendingGoogleAuth.delete(k);
    }
  }
}

function resolveRequestOrigin(req) {
  const fwdProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const host = String(req.headers.host || `localhost:${PORT}`);
  const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const proto = fwdProto || (isLocal ? "http" : "https");
  return `${proto}://${host}`;
}

function renderGoogleResultHtml(ok, title, detail) {
  const badgeBg = ok ? "#143622" : "#3b1219";
  const badgeColor = ok ? "#6ee7b7" : "#fda4af";
  const badgeBorder = ok ? "#10b981" : "#f43f5e";
  const badgeText = ok ? "เข้าสู่ระบบสำเร็จ" : "ไม่สามารถเข้าสู่ระบบได้";
  const autoCloseScript = ok ? `<script>setTimeout(() => { try { window.close(); } catch {} }, 1200);</script>` : "";
  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} · Thai Legends Online</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0d0a08; color:#f7edd4; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:24px; }
    .card { max-width:480px; width:100%; background:#17120e; border:1px solid #c99c46; border-radius:12px; padding:24px 28px; box-shadow:0 20px 60px rgba(0,0,0,.6); text-align:center; }
    .badge { display:inline-block; padding:4px 12px; border-radius:999px; background:${badgeBg}; color:${badgeColor}; border:1px solid ${badgeBorder}; font-size:12px; font-weight:600; margin-bottom:14px; }
    h1 { margin:0 0 10px; font-size:20px; color:#fde68a; }
    p { line-height:1.6; color:#dfd4be; font-size:14px; margin:0 0 18px; }
    button { padding:10px 18px; border-radius:8px; background:#b45309; color:#fff8e0; border:1px solid #f59e0b; font-weight:600; font-size:14px; cursor:pointer; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${badgeText}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(detail)}</p>
    <button onclick="window.close()">ปิดหน้าต่างนี้</button>
  </div>
  ${autoCloseScript}
</body>
</html>`;
}

function upsertGoogleAccount(payload) {
  const sub = String(payload && payload.sub || "").trim();
  if (!sub) {
    return { ok: false, status: 400, error: "ไม่พบรหัสผู้ใช้ Google (sub)" };
  }
  const db = readAccountsDb();
  const key = `google_${sub.toLowerCase()}`;
  if (!db.accounts[key]) {
    const emailRaw = String(payload.email || "");
    const sanitized = emailRaw.split("@")[0].replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 16);
    const displayHandle = sanitized || `g_${sub.slice(0, 10)}`;
    db.accounts[key] = {
      id: crypto.randomUUID(),
      username: displayHandle,
      recovery_hint: emailRaw.toLowerCase(),
      auth_provider: "google",
      status: REQUIRE_ADMIN_APPROVAL ? "pending" : "active",
      created_at: new Date().toISOString(),
      characters: [],
    };
    writeAccountsDb(db);
  }
  const acc = db.accounts[key];
  if (acc.status === "pending") {
    return { ok: false, status: 403, error: "บัญชี Google นี้อยู่ระหว่างรอแอดมินอนุมัติ (/admin)" };
  }
  if (acc.status === "banned") {
    return { ok: false, status: 403, error: "บัญชี Google นี้ถูกระงับการใช้งาน" };
  }
  const token = signToken({ sub: key, id: acc.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
  return {
    ok: true,
    status: 200,
    token,
    account: { id: acc.id, username: acc.username, status: acc.status || "active" },
    characters: Array.isArray(acc.characters) ? acc.characters : [],
  };
}

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadOrCreateSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (fs.existsSync(SECRET_KEY_PATH)) {
    const existing = fs.readFileSync(SECRET_KEY_PATH, "utf8").trim();
    if (existing.length >= 16) return existing;
  }
  const fresh = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(SECRET_KEY_PATH, fresh, "utf8");
  return fresh;
}

const SESSION_SECRET = loadOrCreateSecret();

function readAccountsDb() {
  try {
    if (!fs.existsSync(ACCOUNTS_PATH)) {
      return { accounts: {} };
    }
    const raw = fs.readFileSync(ACCOUNTS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.accounts && typeof parsed.accounts === "object") {
      return parsed;
    }
  } catch (err) {
    console.error(`[auth-db] Failed to read ${ACCOUNTS_PATH}: ${err.message}`);
  }
  return { accounts: {} };
}

function writeAccountsDb(db) {
  const tmpPath = `${ACCOUNTS_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), "utf8");
  fs.renameSync(tmpPath, ACCOUNTS_PATH);
}

function hashPassword(password, saltHex = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, saltHex, 64).toString("hex");
  return `${saltHex}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split(":");
  if (parts.length !== 2) return false;
  const [saltHex, expectedHex] = parts;
  const actualBuf = crypto.scryptSync(password, saltHex, 64);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function signToken(payloadObj) {
  const body = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.exp && Date.now() > Number(parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getBearerAccount(req, db) {
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  const claims = verifyToken(token);
  if (!claims || !claims.sub) return null;
  const uname = String(claims.sub).toLowerCase();
  return db.accounts[uname] || null;
}

function jsonResponse(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  });
  res.end(payload);
}

function htmlResponse(res, statusCode, html) {
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-cache",
  });
  res.end(html);
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const txt = Buffer.concat(chunks).toString("utf8").trim();
        resolve(txt ? JSON.parse(txt) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".pck": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".icon": "image/x-icon",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

let godotProc = null;
let godotReady = false;
let activeSockets = 0;

function startGodotServer() {
  if (!ENABLE_GAME_SPAWN) {
    console.log(`[gateway] Auth & Server Gateway mode (SPAWN_GODOT_SERVER disabled)`);
    godotReady = true;
    return;
  }
  const args = ["--headless"];
  if (GODOT_PCK && fs.existsSync(GODOT_PCK)) {
    args.push("--main-pack", GODOT_PCK);
  } else {
    const projDir = process.env.GODOT_PROJECT_DIR || "";
    if (projDir) args.push("--path", projDir);
  }
  args.push(
    "--script",
    "res://scripts/dedicated_server_bootstrap.gd",
    "--",
    "--dedicated-server",
    "--session-server",
    "--transport=ws",
    `--port=${GODOT_WS_PORT}`,
    "--max-clients=32"
  );
  console.log(`[gateway] Spawning Godot headless server: ${GODOT_BIN} ${args.join(" ")}`);
  godotProc = spawn(GODOT_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
  godotProc.stdout.on("data", (chunk) => {
    const text = chunk.toString();
    process.stdout.write(`[godot] ${text}`);
    if (text.includes("DEDICATED_SERVER_READY")) {
      godotReady = true;
    }
  });
  godotProc.stderr.on("data", (chunk) => {
    process.stderr.write(`[godot-err] ${chunk.toString()}`);
  });
  godotProc.on("exit", (code, sig) => {
    console.error(`[gateway] Godot exited code=${code} sig=${sig}; restarting in 3s...`);
    godotReady = false;
    setTimeout(startGodotServer, 3000);
  });
}

function buildServersSnapshot() {
  const loadStatus = activeSockets >= 24 ? "หนาแน่น" : activeSockets >= 8 ? "ปกติ" : "ว่าง";
  return [
    {
      id: "suwannaphum",
      name: "สุวรรณภูมิ (Official · แนะนำ)",
      region: "Asia / Cloud VPS",
      online_players: activeSockets,
      max_players: 32,
      status: godotReady ? loadStatus : "กำลังเริ่มระบบ",
      ws_path: "/ws",
      recommended: true,
      channels: [
        { id: "ch1", name: "CH.1 ตลาดบ้านศิลา", players: activeSockets, max: 32, status: loadStatus, mode: "dedicated" },
        { id: "ch2", name: "CH.2 ลานฝึกหิมพานต์", players: Math.max(0, Math.floor(activeSockets / 2)), max: 32, status: "ว่าง", mode: "dedicated" },
        { id: "ch3", name: "CH.3 เขตสังเวียนอสูร", players: 0, max: 32, status: "ว่าง", mode: "dedicated" },
        { id: "ch4", name: "CH.4 PK สำนักประลอง", players: 0, max: 32, status: "ว่าง", mode: "dedicated" },
      ],
    },
    {
      id: "himmapan",
      name: "หิมพานต์ (สงครามสำนัก)",
      region: "Asia / Cloud VPS",
      online_players: 0,
      max_players: 32,
      status: "ว่าง",
      ws_path: "/ws",
      recommended: false,
      channels: [
        { id: "ch1", name: "CH.1 ประตูนาคา", players: 0, max: 32, status: "ว่าง", mode: "dedicated" },
        { id: "ch2", name: "CH.2 ล่าบอสหิมพานต์", players: 0, max: 32, status: "ว่าง", mode: "dedicated" },
      ],
    },
  ];
}

function safeResolveStatic(urlPath) {
  const cleanUrl = (urlPath || "/").split("?")[0].split("#")[0];
  let rel = decodeURIComponent(cleanUrl);
  if (rel === "/" || rel === "") rel = "/index.html";
  const candidate = path.resolve(WEB_DIR, "." + rel);
  if (!candidate.startsWith(WEB_DIR)) return null;
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  return null;
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
}

function renderStatusHtml(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "https");
  const host = String(req.headers.host || `localhost:${PORT}`);
  const originUrl = `${proto}://${host}`;
  const webClientUrl = String(process.env.WEB_CLIENT_URL || "https://armmer1141-thai-legends-online.static.hf.space/").trim();
  const db = readAccountsDb();
  const accountCount = Object.keys(db.accounts || {}).length;
  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Thai Legends Online · Cloud Auth & Server Gateway</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0d0a08; color:#f7edd4; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:24px; }
    .card { max-width:580px; width:100%; background:#17120e; border:1px solid #c99c46; border-radius:12px; padding:24px 28px; box-shadow:0 20px 60px rgba(0,0,0,.6); }
    h1 { margin:0 0 8px; font-size:22px; color:#fde68a; }
    .badge { display:inline-block; padding:4px 10px; border-radius:999px; background:#143622; color:#6ee7b7; border:1px solid #10b981; font-size:12px; font-weight:600; margin-bottom:16px; }
    p { line-height:1.6; color:#dfd4be; font-size:14px; }
    .box { background:#0b0907; border:1px solid #594423; border-radius:8px; padding:12px 14px; font-family:monospace; color:#fef08a; font-size:13px; word-break:break-all; margin:12px 0; }
    a.btn { display:inline-block; margin-top:10px; margin-right:8px; padding:10px 16px; border-radius:8px; background:#b45309; color:#fff8e0; text-decoration:none; font-weight:600; font-size:14px; }
    a.btn.sec { background:#1e293b; border:1px solid #475569; }
    ul { margin:14px 0 0; padding-left:18px; color:#cbbda4; font-size:13px; line-height:1.7; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">ONLINE · พร้อมเชื่อมต่อ</div>
    <h1>Thai Legends Online · Cloud Gateway</h1>
    <p>เซิร์ฟเวอร์ระบบ Login / สมัครสมาชิก / รีเซ็ตรหัสผ่าน / รายชื่อเซิร์ฟเวอร์ กำลังทำงานปกติ (จำนวนบัญชีที่สมัครแล้ว: <b>${accountCount}</b>)</p>
    <div class="box">${escapeHtml(originUrl)}</div>
    <a class="btn" href="${escapeHtml(webClientUrl)}" target="_blank">เข้าเล่นผ่านเว็บ</a>
    <a class="btn sec" href="/admin">หน้าจัดการแอดมิน (/admin)</a>
    <ul>
      <li>สถานะระบบ: <a href="/healthz" style="color:#fde68a">/healthz</a></li>
      <li>รายชื่อเซิร์ฟเวอร์: <a href="/api/servers" style="color:#fde68a">/api/servers</a></li>
      <li>สถานะ Auth/Google/Approval: <a href="/api/auth/config" style="color:#fde68a">/api/auth/config</a></li>
    </ul>
  </div>
</body>
</html>`;
}

function renderAdminHtml(key, db) {
  const accounts = Object.values(db.accounts || {});
  const rows = accounts.map((acc) => {
    const chars = Array.isArray(acc.characters) ? acc.characters : [];
    const status = acc.status || "active";
    const statusBadge = status === "active"
      ? `<span style="color:#6ee7b7">ใช้งานได้ (active)</span>`
      : status === "pending"
      ? `<span style="color:#fde68a">รออนุมัติ (pending)</span>`
      : `<span style="color:#fda4af">ถูกระงับ (${escapeHtml(status)})</span>`;
    return `<tr>
      <td><b>${escapeHtml(acc.username)}</b><br><small style="color:#94a3b8">${escapeHtml(acc.auth_provider || "password")}</small></td>
      <td>${escapeHtml(acc.recovery_hint || "-")}</td>
      <td>${statusBadge}</td>
      <td>${chars.length} ตัว</td>
      <td>${escapeHtml(String(acc.created_at || "").slice(0, 19).replace("T", " "))}</td>
      <td>
        <button onclick="act('${escapeHtml(acc.username)}','approve')">อนุมัติ</button>
        <button onclick="act('${escapeHtml(acc.username)}','ban')">แบน</button>
        <button onclick="resetPw('${escapeHtml(acc.username)}')">รีเซ็ตรหัส</button>
      </td>
    </tr>`;
  }).join("");

  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Admin · Thai Legends Online</title>
  <style>
    body { margin:0; font-family: system-ui, sans-serif; background:#0d0a08; color:#f7edd4; padding:24px; }
    .wrap { max-width:980px; margin:0 auto; background:#17120e; border:1px solid #c99c46; border-radius:12px; padding:20px 24px; }
    h1 { margin:0 0 6px; color:#fde68a; font-size:20px; }
    table { width:100%; border-collapse:collapse; margin-top:16px; font-size:13px; }
    th, td { border-bottom:1px solid #33291f; padding:10px 8px; text-align:left; vertical-align:top; }
    th { color:#fde68a; }
    button { background:#271e15; color:#fde68a; border:1px solid #b48a3c; border-radius:6px; padding:5px 9px; cursor:pointer; margin-right:4px; font-size:12px; }
    button:hover { background:#452c16; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>แผงควบคุมแอดมิน · Thai Legends Online</h1>
    <p style="color:#cbd5e1;font-size:13px">โหมดสมัครปัจจุบัน: <b>${REQUIRE_ADMIN_APPROVAL ? "ต้องรอแอดมินกดอนุมัติ" : "สมัครแล้วเข้าเล่นได้ทันที (Auto-Approve)"}</b> · จำนวนบัญชีทั้งหมด: <b>${accounts.length}</b> · เก็บข้อมูลที่: <code>${escapeHtml(ACCOUNTS_PATH)}</code></p>
    <table>
      <thead><tr><th>ไอดี</th><th>คำช่วยจำ/อีเมล</th><th>สถานะ</th><th>ตัวละคร</th><th>วันที่สมัคร</th><th>จัดการ</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" style="text-align:center;color:#94a3b8">ยังไม่มีผู้สมัคร</td></tr>'}</tbody>
    </table>
  </div>
  <script>
    const KEY = ${JSON.stringify(key)};
    async function act(username, action, extra = {}) {
      const r = await fetch('/api/admin/action?key=' + encodeURIComponent(KEY), {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ username, action, ...extra })
      });
      const j = await r.json();
      alert(j.message || j.error || 'เสร็จสิ้น');
      location.reload();
    }
    function resetPw(username) {
      const npw = prompt('กรอกรหัสผ่านใหม่สำหรับ ' + username + ' (4-64 ตัว):');
      if (npw) act(username, 'reset_password', { new_password: npw });
    }
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const fullUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const urlPath = fullUrl.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    });
    res.end();
    return;
  }

  if (urlPath === "/healthz") {
    jsonResponse(res, 200, {
      ok: true,
      godotReady,
      wsPort: GODOT_WS_PORT,
      activeWsConnections: activeSockets,
      webDirExists: fs.existsSync(path.join(WEB_DIR, "index.html")),
    });
    return;
  }

  if (urlPath === "/api/auth/config" && req.method === "GET") {
    jsonResponse(res, 200, {
      ok: true,
      googleEnabled: Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
      googleClientId: GOOGLE_CLIENT_ID,
      requireApproval: REQUIRE_ADMIN_APPROVAL,
    });
    return;
  }

  if (urlPath === "/auth/google/start" && req.method === "GET") {
    const state = String(fullUrl.searchParams.get("state") || "").trim();
    if (!GOOGLE_STATE_RE.test(state)) {
      htmlResponse(res, 400, renderGoogleResultHtml(false, "คำขอไม่ถูกต้อง", "รหัส state สำหรับเชื่อมต่อ Google ไม่ถูกต้อง กรุณากดจากในเกมใหม่อีกครั้ง"));
      return;
    }
    prunePendingGoogleAuth();
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      pendingGoogleAuth.set(state, {
        pending: false,
        ok: false,
        error: "ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET บนเซิร์ฟเวอร์ Render",
        expiresAt: Date.now() + 120_000,
      });
      htmlResponse(res, 501, renderGoogleResultHtml(false, "ยังไม่เปิดใช้งาน Google Login", "เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID หรือ GOOGLE_CLIENT_SECRET กรุณากลับไปสมัครด้วยไอดีและรหัสผ่านในเกมก่อนครับ"));
      return;
    }
    pendingGoogleAuth.set(state, { pending: true, ok: true, expiresAt: Date.now() + 5 * 60_000 });
    const redirectUri = `${resolveRequestOrigin(req)}/auth/google/callback`;
    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", GOOGLE_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("prompt", "select_account");
    res.writeHead(302, { Location: authUrl.toString(), "Cache-Control": "no-store" });
    res.end();
    return;
  }

  if (urlPath === "/auth/google/callback" && req.method === "GET") {
    const code = String(fullUrl.searchParams.get("code") || "").trim();
    const state = String(fullUrl.searchParams.get("state") || "").trim();
    const oauthErr = String(fullUrl.searchParams.get("error") || "").trim();
    prunePendingGoogleAuth();
    const validState = GOOGLE_STATE_RE.test(state);
    if (oauthErr || !code || !validState) {
      const msg = oauthErr === "access_denied" ? "ยกเลิกการเข้าสู่ระบบด้วย Google" : "ยืนยันตัวตนกับ Google ไม่สำเร็จ";
      if (validState) {
        pendingGoogleAuth.set(state, { pending: false, ok: false, error: msg, expiresAt: Date.now() + 120_000 });
      }
      htmlResponse(res, 400, renderGoogleResultHtml(false, "เข้าสู่ระบบด้วย Google ไม่สำเร็จ", `${msg} สามารถปิดหน้านี้และกลับไปที่เกมได้`));
      return;
    }
    try {
      const redirectUri = `${resolveRequestOrigin(req)}/auth/google/callback`;
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }).toString(),
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || (!tokenData.id_token && !tokenData.access_token)) {
        const msg = "แลกเปลี่ยนโทเคนกับ Google ไม่สำเร็จ";
        pendingGoogleAuth.set(state, { pending: false, ok: false, error: msg, expiresAt: Date.now() + 120_000 });
        htmlResponse(res, 401, renderGoogleResultHtml(false, "ยืนยันตัวตนไม่สำเร็จ", msg));
        return;
      }
      let payload = null;
      if (tokenData.id_token) {
        const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(String(tokenData.id_token))}`);
        if (verifyRes.ok) {
          payload = await verifyRes.json();
          if (payload.aud !== GOOGLE_CLIENT_ID) {
            payload = null;
          }
        }
      } else if (tokenData.access_token) {
        const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
          headers: { Authorization: `Bearer ${String(tokenData.access_token)}` },
        });
        if (userRes.ok) {
          payload = await userRes.json();
        }
      }
      if (!payload || !payload.sub) {
        const msg = "ตรวจสอบข้อมูลบัญชี Google ไม่สำเร็จ";
        pendingGoogleAuth.set(state, { pending: false, ok: false, error: msg, expiresAt: Date.now() + 120_000 });
        htmlResponse(res, 401, renderGoogleResultHtml(false, "ยืนยันตัวตนไม่สำเร็จ", msg));
        return;
      }
      const result = upsertGoogleAccount(payload);
      if (!result.ok) {
        pendingGoogleAuth.set(state, { pending: false, ok: false, error: result.error, expiresAt: Date.now() + 120_000 });
        htmlResponse(res, result.status || 403, renderGoogleResultHtml(false, "ไม่สามารถเข้าเล่นได้", result.error));
        return;
      }
      pendingGoogleAuth.set(state, {
        pending: false,
        ok: true,
        token: result.token,
        account: result.account,
        characters: result.characters,
        expiresAt: Date.now() + 5 * 60_000,
      });
      htmlResponse(
        res,
        200,
        renderGoogleResultHtml(
          true,
          "เข้าสู่ระบบด้วย Google สำเร็จ!",
          `ยินดีต้อนรับ ${result.account.username} — กลับไปที่หน้าต่างเกมได้เลย (หน้าต่างนี้จะปิดอัตโนมัติ)`
        )
      );
    } catch (err) {
      pendingGoogleAuth.set(state, { pending: false, ok: false, error: err.message, expiresAt: Date.now() + 120_000 });
      htmlResponse(res, 500, renderGoogleResultHtml(false, "เกิดข้อผิดพลาด", err.message));
    }
    return;
  }

  if (urlPath === "/api/auth/google/poll" && req.method === "GET") {
    const state = String(fullUrl.searchParams.get("state") || "").trim();
    if (!GOOGLE_STATE_RE.test(state)) {
      jsonResponse(res, 400, { ok: false, pending: false, error: "Invalid state" });
      return;
    }
    prunePendingGoogleAuth();
    const entry = pendingGoogleAuth.get(state);
    if (!entry) {
      jsonResponse(res, 200, { ok: false, pending: false, expired: true, error: "หมดเวลาการเชื่อมต่อ Google กรุณากดลองใหม่อีกครั้ง" });
      return;
    }
    if (entry.pending) {
      jsonResponse(res, 200, { ok: true, pending: true });
      return;
    }
    pendingGoogleAuth.delete(state);
    jsonResponse(res, 200, {
      ok: Boolean(entry.ok),
      pending: false,
      token: entry.token || "",
      account: entry.account || null,
      characters: Array.isArray(entry.characters) ? entry.characters : [],
      error: entry.error || "",
    });
    return;
  }

  if (urlPath === "/api/servers" && req.method === "GET") {
    jsonResponse(res, 200, {
      ok: true,
      godotReady,
      servers: buildServersSnapshot(),
    });
    return;
  }

  if (urlPath === "/api/auth/register" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawUser = String(body.username || "").trim();
      const password = String(body.password || "");
      const recoveryHint = String(body.recovery_hint || "").trim().toLowerCase();
      if (!/^[a-zA-Z0-9_]{3,16}$/.test(rawUser)) {
        jsonResponse(res, 400, { ok: false, error: "ชื่อผู้ใช้ต้องเป็น a-z, A-Z, 0-9 หรือ _ ยาว 3–16 ตัวอักษร" });
        return;
      }
      if (password.length < 4 || password.length > 64) {
        jsonResponse(res, 400, { ok: false, error: "รหัสผ่านต้องยาว 4–64 ตัวอักษร" });
        return;
      }
      const db = readAccountsDb();
      const key = rawUser.toLowerCase();
      if (db.accounts[key]) {
        jsonResponse(res, 409, { ok: false, error: "ชื่อบัญชีนี้มีผู้ใช้งานแล้ว" });
        return;
      }
      const accountId = crypto.randomUUID();
      const initialStatus = REQUIRE_ADMIN_APPROVAL ? "pending" : "active";
      db.accounts[key] = {
        id: accountId,
        username: rawUser,
        password_hash: hashPassword(password),
        recovery_hint: recoveryHint,
        auth_provider: "password",
        status: initialStatus,
        created_at: new Date().toISOString(),
        characters: [],
      };
      writeAccountsDb(db);
      if (initialStatus === "pending") {
        jsonResponse(res, 201, {
          ok: true,
          pending: true,
          message: "สมัครสมาชิกสำเร็จ กรุณารอแอดมินอนุมัติบัญชีที่หน้า /admin ก่อนเข้าเล่น",
          account: { id: accountId, username: rawUser, status: "pending" },
        });
        return;
      }
      const token = signToken({ sub: key, id: accountId, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
      jsonResponse(res, 201, {
        ok: true,
        pending: false,
        token,
        account: { id: accountId, username: rawUser, status: "active", created_at: db.accounts[key].created_at },
        characters: [],
      });
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath === "/api/auth/login" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawUser = String(body.username || "").trim();
      const password = String(body.password || "");
      const db = readAccountsDb();
      const acc = db.accounts[rawUser.toLowerCase()];
      if (!acc || !verifyPassword(password, acc.password_hash)) {
        jsonResponse(res, 401, { ok: false, error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" });
        return;
      }
      if (acc.status === "pending") {
        jsonResponse(res, 403, { ok: false, error: "บัญชีนี้อยู่ระหว่างรอแอดมินกดอนุมัติ (/admin)" });
        return;
      }
      if (acc.status === "banned") {
        jsonResponse(res, 403, { ok: false, error: "บัญชีนี้ถูกระงับการใช้งาน" });
        return;
      }
      const token = signToken({ sub: acc.username.toLowerCase(), id: acc.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
      jsonResponse(res, 200, {
        ok: true,
        token,
        account: { id: acc.id, username: acc.username, status: acc.status || "active", created_at: acc.created_at },
        characters: Array.isArray(acc.characters) ? acc.characters : [],
      });
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath === "/api/auth/reset-password" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawUser = String(body.username || "").trim();
      const hint = String(body.recovery_hint || "").trim().toLowerCase();
      const newPw = String(body.new_password || "");
      if (newPw.length < 4 || newPw.length > 64) {
        jsonResponse(res, 400, { ok: false, error: "รหัสผ่านใหม่ต้องยาว 4–64 ตัวอักษร" });
        return;
      }
      const db = readAccountsDb();
      const key = rawUser.toLowerCase();
      const acc = db.accounts[key];
      if (!acc) {
        jsonResponse(res, 404, { ok: false, error: "ไม่พบชื่อผู้ใช้นี้ในระบบ" });
        return;
      }
      const storedHint = String(acc.recovery_hint || "").trim().toLowerCase();
      if (!storedHint || storedHint !== hint) {
        jsonResponse(res, 403, { ok: false, error: "อีเมลหรือคำช่วยจำตอนสมัครไม่ตรงกัน" });
        return;
      }
      acc.password_hash = hashPassword(newPw);
      writeAccountsDb(db);
      jsonResponse(res, 200, { ok: true, message: "ตั้งรหัสผ่านใหม่สำเร็จ! สามารถเข้าสู่ระบบได้ทันที" });
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath === "/api/auth/google" && req.method === "POST") {
    try {
      if (!GOOGLE_CLIENT_ID) {
        jsonResponse(res, 501, { ok: false, error: "ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID บนเซิร์ฟเวอร์ Render" });
        return;
      }
      const body = await readJsonBody(req);
      const idToken = String(body.id_token || "").trim();
      if (!idToken) {
        jsonResponse(res, 400, { ok: false, error: "ไม่พบ Google id_token" });
        return;
      }
      const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
      if (!verifyRes.ok) {
        jsonResponse(res, 401, { ok: false, error: "ยืนยันตัวตน Google Token ไม่สำเร็จ" });
        return;
      }
      const payload = await verifyRes.json();
      if (payload.aud !== GOOGLE_CLIENT_ID) {
        jsonResponse(res, 401, { ok: false, error: "Google Client ID ไม่ตรงกับเซิร์ฟเวอร์" });
        return;
      }
      const result = upsertGoogleAccount(payload);
      if (!result.ok) {
        jsonResponse(res, result.status || 403, { ok: false, error: result.error });
        return;
      }
      jsonResponse(res, 200, {
        ok: true,
        token: result.token,
        account: result.account,
        characters: result.characters,
      });
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath === "/admin" && req.method === "GET") {
    const provided = String(fullUrl.searchParams.get("key") || "");
    if (provided !== ADMIN_KEY) {
      htmlResponse(res, 200, `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>Admin Login</title></head><body style="background:#0d0a08;color:#fde68a;font-family:sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center"><form method="GET" action="/admin" style="background:#17120e;border:1px solid #c99c46;padding:24px;border-radius:12px"><h2>Admin · Thai Legends Online</h2><p>กรอกรหัสผ่านแอดมิน (ADMIN_KEY):</p><input name="key" type="password" placeholder="รหัสแอดมิน" style="padding:8px;width:240px" /> <button type="submit" style="padding:8px 14px">เข้าดู</button></form></body></html>`);
      return;
    }
    htmlResponse(res, 200, renderAdminHtml(provided, readAccountsDb()));
    return;
  }

  if (urlPath === "/api/admin/action" && req.method === "POST") {
    const provided = String(fullUrl.searchParams.get("key") || "");
    if (provided !== ADMIN_KEY) {
      jsonResponse(res, 401, { ok: false, error: "รหัสผ่านแอดมินไม่ถูกต้อง" });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const uname = String(body.username || "").trim().toLowerCase();
      const action = String(body.action || "");
      const db = readAccountsDb();
      const acc = db.accounts[uname] || Object.values(db.accounts).find((a) => String(a.username || "").toLowerCase() === uname);
      if (!acc) {
        jsonResponse(res, 404, { ok: false, error: "ไม่พบผู้ใช้" });
        return;
      }
      if (action === "approve") acc.status = "active";
      else if (action === "ban") acc.status = "banned";
      else if (action === "reset_password") {
        const npw = String(body.new_password || "");
        if (npw.length < 4 || npw.length > 64) {
          jsonResponse(res, 400, { ok: false, error: "รหัสผ่านใหม่ต้องยาว 4–64 ตัวอักษร" });
          return;
        }
        acc.password_hash = hashPassword(npw);
      } else {
        jsonResponse(res, 400, { ok: false, error: "คำสั่งไม่ถูกต้อง" });
        return;
      }
      writeAccountsDb(db);
      jsonResponse(res, 200, { ok: true, message: `อัปเดตบัญชี ${acc.username} (${action}) สำเร็จ` });
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath === "/api/characters" && req.method === "GET") {
    const db = readAccountsDb();
    const acc = getBearerAccount(req, db);
    if (!acc) {
      jsonResponse(res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" });
      return;
    }
    jsonResponse(res, 200, { ok: true, characters: Array.isArray(acc.characters) ? acc.characters : [] });
    return;
  }

  if (urlPath === "/api/characters" && req.method === "POST") {
    try {
      const db = readAccountsDb();
      const acc = getBearerAccount(req, db);
      if (!acc) {
        jsonResponse(res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" });
        return;
      }
      const body = await readJsonBody(req);
      const slotIdx = Number(body.slot_index);
      const displayName = String(body.display_name || "").trim();
      const heroClass = String(body.hero_class || "muaythai").trim().toLowerCase();
      if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx > 2) {
        jsonResponse(res, 400, { ok: false, error: "ช่องตัวละครไม่ถูกต้อง (0-2)" });
        return;
      }
      if (displayName.length < 2 || displayName.length > 20) {
        jsonResponse(res, 400, { ok: false, error: "ชื่อตัวละครต้องยาว 2–20 ตัวอักษร" });
        return;
      }
      if (!Array.isArray(acc.characters)) acc.characters = [];
      const charId = String(body.character_id || crypto.randomBytes(16).toString("hex"));
      const entry = {
        slot_index: slotIdx,
        character_id: charId,
        display_name: displayName,
        hero_class: heroClass,
        server_id: String(body.server_id || "suwannaphum"),
        level: Math.max(1, Number(body.level || 1)),
        gold: Math.max(0, Number(body.gold || 500)),
        updated_at: new Date().toISOString(),
      };
      acc.characters = acc.characters.filter((c) => Number(c.slot_index) !== slotIdx);
      acc.characters.push(entry);
      acc.characters.sort((a, b) => Number(a.slot_index) - Number(b.slot_index));
      writeAccountsDb(db);
      jsonResponse(res, 200, { ok: true, character: entry, characters: acc.characters });
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath.startsWith("/api/characters/") && req.method === "DELETE") {
    const db = readAccountsDb();
    const acc = getBearerAccount(req, db);
    if (!acc) {
      jsonResponse(res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" });
      return;
    }
    const slotIdx = Number(urlPath.slice("/api/characters/".length));
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx > 2) {
      jsonResponse(res, 400, { ok: false, error: "ช่องตัวละครไม่ถูกต้อง" });
      return;
    }
    acc.characters = (Array.isArray(acc.characters) ? acc.characters : []).filter(
      (c) => Number(c.slot_index) !== slotIdx
    );
    writeAccountsDb(db);
    jsonResponse(res, 200, { ok: true, characters: acc.characters });
    return;
  }

  const filePath = safeResolveStatic(req.url);
  if (!filePath) {
    if (urlPath === "/" || urlPath === "/index.html") {
      htmlResponse(res, 200, renderStatusHtml(req));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  const headers = {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  };
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
});

server.on("upgrade", (req, socket, head) => {
  const upstream = net.connect(GODOT_WS_PORT, "127.0.0.1");
  activeSockets += 1;
  let decremented = false;
  const cleanup = () => {
    if (!decremented) {
      decremented = true;
      activeSockets = Math.max(0, activeSockets - 1);
    }
    if (!socket.destroyed) socket.destroy();
    if (!upstream.destroyed) upstream.destroy();
  };

  upstream.on("connect", () => {
    let rawHeaders = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      rawHeaders += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    rawHeaders += "\r\n";
    upstream.write(rawHeaders);
    if (head && head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });

  upstream.on("error", (err) => {
    console.error(`[gateway] WS upstream error (${crypto.randomUUID().slice(0, 8)}): ${err.message}`);
    cleanup();
  });
  socket.on("error", cleanup);
  upstream.on("close", cleanup);
  socket.on("close", cleanup);
});

process.on("SIGINT", () => {
  if (godotProc && !godotProc.killed) godotProc.kill("SIGTERM");
  process.exit(0);
});
process.on("SIGTERM", () => {
  if (godotProc && !godotProc.killed) godotProc.kill("SIGTERM");
  process.exit(0);
});

startGodotServer();
server.listen(PORT, HOST, () => {
  console.log(`[gateway] Thai Legends Online listening on http://${HOST}:${PORT}`);
  console.log(`[gateway] Serving Web build from: ${WEB_DIR}`);
  console.log(`[gateway] Persistent Account DB: ${ACCOUNTS_PATH}`);
  console.log(`[gateway] WebSocket endpoint: ws://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}/ws`);
});
