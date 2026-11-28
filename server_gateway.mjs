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
const ADMIN_KEY = String(process.env.ADMIN_KEY || "").trim();
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");

const ALLOWED_HERO_CLASSES = new Set(["muaythai", "swordsman", "archer", "mage"]);
const ALLOWED_SERVER_IDS = new Set(["suwannaphum", "himmapan", "local"]);
const ALLOWED_EXACT_ORIGINS = new Set([
  "https://armmer1141-thai-legends-online.static.hf.space",
  "https://thai-legends-online-server.onrender.com",
  "https://huggingface.co",
]);
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const GOOGLE_STATE_RE = /^[a-zA-Z0-9_-]{12,64}$/;
const CHAR_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const ADMIN_COOKIE_NAME = "tlo_admin_session";
const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const RATE_LIMIT_MAX_BUCKETS = 5000;
const PENDING_GOOGLE_MAX = 500;

const pendingGoogleAuth = new Map();
const rateLimitBuckets = new Map();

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

function safeEqualSecret(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  if (!strA || !strB) return false;
  const hashA = crypto.createHash("sha256").update(strA, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(strB, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getClientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  if (fwd) return fwd;
  return String(req.socket && req.socket.remoteAddress || "unknown");
}

function checkRateLimit(bucketKey, maxHits, windowMs) {
  const now = Date.now();
  if (rateLimitBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
    for (const [k, v] of rateLimitBuckets.entries()) {
      if (!v || now > v.resetAt) {
        rateLimitBuckets.delete(k);
      }
    }
    if (rateLimitBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
      const oldestKey = rateLimitBuckets.keys().next().value;
      if (oldestKey !== undefined) rateLimitBuckets.delete(oldestKey);
    }
  }
  const existing = rateLimitBuckets.get(bucketKey);
  if (!existing || now > existing.resetAt) {
    rateLimitBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (existing.count >= maxHits) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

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

function resolveCanonicalOrigin(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  return resolveRequestOrigin(req);
}

function isOriginAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_EXACT_ORIGINS.has(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

function getCorsHeaders(req, isAdminRoute = false) {
  if (isAdminRoute) return {};
  const origin = String(req.headers.origin || "").trim();
  if (!origin || !isOriginAllowed(origin)) {
    return { Vary: "Origin" };
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    Vary: "Origin",
  };
}

function securityHeaders(isHtml = false) {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  };
  if (isHtml) {
    headers["Content-Security-Policy"] =
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
  }
  return headers;
}

function parseCookies(req) {
  const out = {};
  const raw = String(req.headers.cookie || "");
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function issueAdminSession() {
  const csrfToken = crypto.randomBytes(24).toString("base64url");
  const cookieValue = signToken({
    role: "admin",
    csrf: csrfToken,
    exp: Date.now() + ADMIN_SESSION_TTL_MS,
  });
  return { cookieValue, csrfToken };
}

function verifyAdminSession(req) {
  const cookies = parseCookies(req);
  const rawCookie = cookies[ADMIN_COOKIE_NAME];
  if (!rawCookie) return null;
  const claims = verifyToken(rawCookie);
  if (!claims || claims.role !== "admin" || !claims.csrf) return null;
  return claims;
}

function isSameOriginAdminRequest(req) {
  const expectedOrigin = resolveRequestOrigin(req);
  const origin = String(req.headers.origin || "").trim();
  if (origin) {
    return origin === expectedOrigin || (PUBLIC_BASE_URL && origin === PUBLIC_BASE_URL);
  }
  const referer = String(req.headers.referer || "").trim();
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      return refOrigin === expectedOrigin || (PUBLIC_BASE_URL && refOrigin === PUBLIC_BASE_URL);
    } catch {
      return false;
    }
  }
  return false;
}

function readAccountsDb() {
  try {
    if (!fs.existsSync(ACCOUNTS_PATH)) {
      return { accounts: Object.create(null) };
    }
    const raw = fs.readFileSync(ACCOUNTS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.accounts && typeof parsed.accounts === "object") {
      const cleanAccounts = Object.create(null);
      for (const [k, v] of Object.entries(parsed.accounts)) {
        if (k !== "__proto__" && k !== "constructor" && k !== "prototype" && v && typeof v === "object") {
          cleanAccounts[k] = v;
        }
      }
      return { accounts: cleanAccounts };
    }
  } catch (err) {
    console.error(`[auth-db] Failed to read ${ACCOUNTS_PATH}: ${err.message}`);
  }
  return { accounts: Object.create(null) };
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
  if (!saltHex || !expectedHex) return false;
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
  const key = String(claims.sub).toLowerCase();
  const acc = db.accounts[key];
  if (!acc) return null;
  if ((acc.status || "active") !== "active") return null;
  if (Number(claims.tv || 1) !== Number(acc.token_version || 1)) return null;
  return acc;
}

function jsonResponse(req, res, statusCode, data, extraHeaders = {}, isAdminRoute = false) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...securityHeaders(false),
    ...getCorsHeaders(req, isAdminRoute),
    ...extraHeaders,
  });
  res.end(payload);
}

function htmlResponse(res, statusCode, html, extraHeaders = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
    ...securityHeaders(true),
    ...extraHeaders,
  });
  res.end(html);
}

function readRawBody(req, maxBytes = 65536) {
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
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJsonBody(req, maxBytes = 65536) {
  const txt = (await readRawBody(req, maxBytes)).trim();
  if (!txt) return {};
  try {
    return JSON.parse(txt);
  } catch {
    throw new Error("Invalid JSON");
  }
}

async function readFormOrJsonBody(req, maxBytes = 65536) {
  const raw = (await readRawBody(req, maxBytes)).trim();
  if (!raw) return {};
  const ct = String(req.headers["content-type"] || "").toLowerCase();
  if (ct.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(raw);
    const out = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  }
  try {
    return JSON.parse(raw);
  } catch {
    const params = new URLSearchParams(raw);
    const out = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  }
}

function upsertGoogleAccount(payload) {
  const sub = String(payload && payload.sub || "").trim();
  if (!sub) {
    return { ok: false, status: 400, error: "ไม่พบรหัสผู้ใช้ Google (sub)" };
  }
  const iss = String(payload && payload.iss || "").trim();
  if (iss && !GOOGLE_ISSUERS.has(iss)) {
    return { ok: false, status: 401, error: "แหล่งออกโทเคน Google (iss) ไม่ถูกต้อง" };
  }
  const emailVerified = payload && (payload.email_verified === true || payload.email_verified === "true");
  if (!emailVerified) {
    return { ok: false, status: 401, error: "อีเมลบัญชี Google ยังไม่ได้รับการยืนยัน" };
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
      token_version: 1,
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
  const token = signToken({
    sub: key,
    id: acc.id,
    tv: Number(acc.token_version || 1),
    exp: Date.now() + 1000 * 60 * 60 * 24 * 30,
  });
  return {
    ok: true,
    status: 200,
    token,
    account: {
      id: acc.id,
      username: acc.username,
      status: acc.status || "active",
      auth_provider: acc.auth_provider || "google",
    },
    characters: Array.isArray(acc.characters) ? acc.characters : [],
  };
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
  let rel;
  try {
    rel = decodeURIComponent(cleanUrl);
  } catch {
    return null;
  }
  if (rel.includes("\0")) return null;
  if (rel === "/" || rel === "") rel = "/index.html";
  const candidate = path.resolve(WEB_DIR, "." + rel);
  if (candidate !== WEB_DIR && !candidate.startsWith(WEB_DIR + path.sep)) return null;
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  return null;
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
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

function renderStatusHtml(req) {
  const originUrl = resolveCanonicalOrigin(req);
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
      <li>นโยบายความเป็นส่วนตัว: <a href="/privacy" style="color:#fde68a">/privacy</a> · เงื่อนไขการใช้งาน: <a href="/terms" style="color:#fde68a">/terms</a></li>
    </ul>
  </div>
</body>
</html>`;
}

function renderLegalHtml(kind) {
  const isPrivacy = kind === "privacy";
  const title = isPrivacy ? "Privacy Policy · นโยบายความเป็นส่วนตัว" : "Terms of Service · ข้อกำหนดการใช้งาน";
  const body = isPrivacy
    ? `<h2>การเก็บและใช้งานข้อมูล · Data Usage</h2>
       <p>Thai Legends Online เก็บข้อมูลเท่าที่จำเป็นสำหรับการยืนยันตัวตนและการบันทึกตัวละครในเกม ได้แก่:</p>
       <ul>
         <li>ชื่อบัญชี (Username) หรือชื่อบัญชีที่สร้างจาก Google Sign-In</li>
         <li>อีเมลหรือคำช่วยจำ (Recovery Hint) สำหรับใช้กู้คืนรหัสผ่าน</li>
         <li>ข้อมูลความคืบหน้าตัวละคร (ช่องตัวละคร ชื่อ อาชีพ เลเวล และเงินสุวรรณ)</li>
       </ul>
       <p>เมื่อเข้าสู่ระบบด้วย Google ระบบจะร้องขอเฉพาะสิทธิ์พื้นฐาน <code>openid</code>, <code>email</code> และ <code>profile</code> เพื่อสร้างและผูกบัญชีผู้เล่นเท่านั้น ไม่มีการอ่านข้อมูลส่วนตัวอื่นหรือส่งต่อให้บุคคลที่สาม</p>
       <p>หากต้องการลบข้อมูลบัญชี สามารถติดต่อผู้ดูแลระบบผ่านอีเมลผู้พัฒนา <code>armmerhammer@gmail.com</code></p>`
    : `<h2>ข้อกำหนดการให้บริการ · Service Terms</h2>
       <p>การใช้งาน Thai Legends Online (ทั้งเวอร์ชัน Web และ Desktop) อยู่ภายใต้ข้อกำหนดดังนี้:</p>
       <ul>
         <li>ผู้เล่นต้องใช้บัญชีอย่างสุจริต ห้ามใช้บอท โปรแกรมโกง หรือโจมตีเซิร์ฟเวอร์</li>
         <li>ผู้ดูแลระบบขอสงวนสิทธิ์ในการระงับบัญชีที่ละเมิดกฎหรือรบกวนผู้เล่นอื่น</li>
         <li>บริการเกมและระบบบันทึกตัวละครให้บริการตามสภาพ ("AS IS") สำหรับการทดสอบและเล่นเกม</li>
       </ul>
       <p>ติดต่อผู้ดูแลระบบ: <code>armmerhammer@gmail.com</code></p>`;
  const webClientUrl = String(process.env.WEB_CLIENT_URL || "https://armmer1141-thai-legends-online.static.hf.space/").trim();
  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} · Thai Legends Online</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0d0a08; color:#f7edd4; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:24px; }
    .card { max-width:680px; width:100%; background:#17120e; border:1px solid #c99c46; border-radius:12px; padding:28px 32px; box-shadow:0 20px 60px rgba(0,0,0,.6); }
    h1 { margin:0 0 12px; font-size:22px; color:#fde68a; }
    h2 { margin:18px 0 8px; font-size:16px; color:#f5d78e; }
    p, li { line-height:1.7; color:#dfd4be; font-size:14px; }
    code { background:#0b0907; padding:2px 6px; border-radius:4px; color:#fef08a; }
    a.btn { display:inline-block; margin-top:16px; padding:9px 16px; border-radius:8px; background:#b45309; color:#fff8e0; text-decoration:none; font-weight:600; font-size:13px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Thai Legends Online · ${escapeHtml(title)}</h1>
    ${body}
    <a class="btn" href="${escapeHtml(webClientUrl)}">กลับไปหน้าเกม</a>
  </div>
</body>
</html>`;
}

function renderAdminLoginHtml(errorMessage = "") {
  const errHtml = errorMessage
    ? `<p style="color:#fda4af;background:#3b1219;border:1px solid #f43f5e;padding:8px 12px;border-radius:8px;font-size:13px">${escapeHtml(errorMessage)}</p>`
    : "";
  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Admin Login · Thai Legends Online</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0d0a08; color:#fde68a; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:24px; }
    .card { width:100%; max-width:380px; background:#17120e; border:1px solid #c99c46; padding:24px 26px; border-radius:12px; box-shadow:0 20px 60px rgba(0,0,0,.6); }
    h2 { margin:0 0 8px; font-size:20px; }
    p { margin:0 0 14px; color:#dfd4be; font-size:13px; }
    input { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #7c5f2b; background:#0b0907; color:#fef08a; font-size:14px; margin-bottom:12px; }
    button { width:100%; padding:10px 14px; border-radius:8px; background:#b45309; color:#fff8e0; border:1px solid #f59e0b; font-weight:600; font-size:14px; cursor:pointer; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/admin/login">
    <h2>Admin · Thai Legends Online</h2>
    <p>กรอกรหัสผ่านผู้ดูแลระบบ (ตั้งค่าไว้ใน Render Env: ADMIN_KEY)</p>
    ${errHtml}
    <input name="key" type="password" placeholder="รหัสแอดมิน" autocomplete="current-password" required />
    <button type="submit">เข้าสู่แผงควบคุมแอดมิน</button>
  </form>
</body>
</html>`;
}

function renderAdminHtml(csrfToken, db) {
  const accounts = Object.entries(db.accounts || {});
  const rows = accounts.map(([dbKey, acc]) => {
    const chars = Array.isArray(acc.characters) ? acc.characters : [];
    const status = acc.status || "active";
    const statusBadge = status === "active"
      ? `<span style="color:#6ee7b7">ใช้งานได้ (active)</span>`
      : status === "pending"
      ? `<span style="color:#fde68a">รออนุมัติ (pending)</span>`
      : `<span style="color:#fda4af">ถูกระงับ (${escapeHtml(status)})</span>`;
    const safeKey = escapeHtml(dbKey);
    const safeUser = escapeHtml(acc.username || dbKey);
    return `<tr class="acc-row" data-search="${escapeHtml((acc.username || "") + " " + (acc.recovery_hint || "") + " " + status).toLowerCase()}">
      <td><b>${safeUser}</b><br><small style="color:#94a3b8">${escapeHtml(acc.auth_provider || "password")}</small></td>
      <td>${escapeHtml(acc.recovery_hint || "-")}</td>
      <td>${statusBadge}</td>
      <td>${chars.length} ตัว</td>
      <td>${escapeHtml(String(acc.created_at || "").slice(0, 19).replace("T", " "))}</td>
      <td>
        <button type="button" data-action="approve" data-key="${safeKey}" data-user="${safeUser}">อนุมัติ</button>
        <button type="button" data-action="ban" data-key="${safeKey}" data-user="${safeUser}">แบน</button>
        <button type="button" data-action="reset_password" data-key="${safeKey}" data-user="${safeUser}">รีเซ็ตรหัส</button>
        <button type="button" data-action="revoke_sessions" data-key="${safeKey}" data-user="${safeUser}">เตะออก</button>
        <button type="button" class="danger" data-action="delete" data-key="${safeKey}" data-user="${safeUser}">ลบบัญชี</button>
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
    .wrap { max-width:1080px; margin:0 auto; background:#17120e; border:1px solid #c99c46; border-radius:12px; padding:20px 24px; }
    .topbar { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
    h1 { margin:0; color:#fde68a; font-size:20px; }
    .controls { display:flex; gap:10px; align-items:center; margin-top:12px; flex-wrap:wrap; }
    input.search { flex:1; min-width:220px; padding:8px 12px; border-radius:8px; border:1px solid #594423; background:#0b0907; color:#fef08a; font-size:13px; }
    table { width:100%; border-collapse:collapse; margin-top:14px; font-size:13px; }
    th, td { border-bottom:1px solid #33291f; padding:10px 8px; text-align:left; vertical-align:top; }
    th { color:#fde68a; }
    button { background:#271e15; color:#fde68a; border:1px solid #b48a3c; border-radius:6px; padding:5px 9px; cursor:pointer; margin:2px 4px 2px 0; font-size:12px; }
    button:hover { background:#452c16; }
    button.danger { background:#3b1219; color:#fda4af; border-color:#be123c; }
    button.danger:hover { background:#5c1926; }
    .logout { background:#1e293b; color:#e2e8f0; border-color:#475569; }
  </style>
</head>
<body>
  <div class="wrap" id="adminRoot" data-csrf="${escapeHtml(csrfToken)}">
    <div class="topbar">
      <h1>แผงควบคุมแอดมิน · Thai Legends Online</h1>
      <form method="POST" action="/admin/logout" style="margin:0">
        <button type="submit" class="logout">ออกจากระบบแอดมิน</button>
      </form>
    </div>
    <p style="color:#cbd5e1;font-size:13px">โหมดสมัครปัจจุบัน: <b>${REQUIRE_ADMIN_APPROVAL ? "ต้องรอแอดมินกดอนุมัติ" : "สมัครแล้วเข้าเล่นได้ทันที (Auto-Approve)"}</b> · จำนวนบัญชีทั้งหมด: <b>${accounts.length}</b></p>
    <div class="controls">
      <input id="searchBox" class="search" type="search" placeholder="ค้นหาไอดี / อีเมล / สถานะ..." />
    </div>
    <table>
      <thead><tr><th>ไอดี</th><th>คำช่วยจำ/อีเมล</th><th>สถานะ</th><th>ตัวละคร</th><th>วันที่สมัคร</th><th>จัดการ</th></tr></thead>
      <tbody id="accountsBody">${rows || '<tr><td colspan="6" style="text-align:center;color:#94a3b8">ยังไม่มีผู้สมัคร</td></tr>'}</tbody>
    </table>
  </div>
  <script>
    const root = document.getElementById('adminRoot');
    const csrf = root ? root.dataset.csrf : '';
    const searchBox = document.getElementById('searchBox');
    if (searchBox) {
      searchBox.addEventListener('input', () => {
        const q = searchBox.value.trim().toLowerCase();
        document.querySelectorAll('#accountsBody tr.acc-row').forEach((tr) => {
          const hay = tr.dataset.search || '';
          tr.style.display = !q || hay.includes(q) ? '' : 'none';
        });
      });
    }
    const tbody = document.getElementById('accountsBody');
    if (tbody) {
      tbody.addEventListener('click', async (ev) => {
        const btn = ev.target.closest('button[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        const dbKey = btn.dataset.key;
        const uname = btn.dataset.user || dbKey;
        let extra = {};
        if (action === 'reset_password') {
          const npw = prompt('กรอกรหัสผ่านใหม่สำหรับ ' + uname + ' (4-64 ตัว):');
          if (!npw) return;
          extra.new_password = npw;
        } else if (action === 'delete') {
          if (!confirm('ยืนยันการลบบัญชี ' + uname + ' ถาวรหรือไม่?')) return;
        }
        const r = await fetch('/api/admin/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Admin-Csrf': csrf },
          body: JSON.stringify({ account_key: dbKey, username: uname, action, ...extra })
        });
        const j = await r.json();
        alert(j.message || j.error || 'เสร็จสิ้น');
        location.reload();
      });
    }
  </script>
</body>
</html>`;
}

function sendRateLimited(req, res, retryAfterSec, isAdminRoute = false) {
  jsonResponse(
    req,
    res,
    429,
    { ok: false, error: `ส่งคำขอถี่เกินไป กรุณารออีก ${retryAfterSec} วินาที` },
    { "Retry-After": String(retryAfterSec), "Cache-Control": "no-store" },
    isAdminRoute
  );
}

const server = http.createServer(async (req, res) => {
  const fullUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const urlPath = fullUrl.pathname;
  const isAdminRoute = urlPath === "/admin" || urlPath.startsWith("/admin/") || urlPath.startsWith("/api/admin/");
  const clientIp = getClientIp(req);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      ...securityHeaders(false),
      ...getCorsHeaders(req, isAdminRoute),
    });
    res.end();
    return;
  }

  if (urlPath === "/healthz" && req.method === "GET") {
    jsonResponse(req, res, 200, {
      ok: true,
      godotReady,
      wsPort: GODOT_WS_PORT,
      activeWsConnections: activeSockets,
      webDirExists: fs.existsSync(path.join(WEB_DIR, "index.html")),
    });
    return;
  }

  if (urlPath === "/privacy" && req.method === "GET") {
    htmlResponse(res, 200, renderLegalHtml("privacy"));
    return;
  }

  if (urlPath === "/terms" && req.method === "GET") {
    htmlResponse(res, 200, renderLegalHtml("terms"));
    return;
  }

  if (urlPath === "/api/auth/config" && req.method === "GET") {
    jsonResponse(req, res, 200, {
      ok: true,
      googleEnabled: Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
      googleClientId: GOOGLE_CLIENT_ID,
      requireApproval: REQUIRE_ADMIN_APPROVAL,
    }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/auth/me" && req.method === "GET") {
    const db = readAccountsDb();
    const acc = getBearerAccount(req, db);
    if (!acc) {
      jsonResponse(req, res, 401, { ok: false, error: "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่" }, { "Cache-Control": "no-store" });
      return;
    }
    jsonResponse(req, res, 200, {
      ok: true,
      account: {
        id: acc.id,
        username: acc.username,
        status: acc.status || "active",
        auth_provider: acc.auth_provider || "password",
      },
      characters: Array.isArray(acc.characters) ? acc.characters : [],
    }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/auth/google/start" && req.method === "GET") {
    const rl = checkRateLimit(`google_start:${clientIp}`, 30, 15 * 60_000);
    if (!rl.allowed) {
      htmlResponse(res, 429, renderGoogleResultHtml(false, "ส่งคำขอถี่เกินไป", `กรุณารอ ${rl.retryAfterSec} วินาทีแล้วลองใหม่อีกครั้ง`));
      return;
    }
    const state = String(fullUrl.searchParams.get("state") || "").trim();
    if (!GOOGLE_STATE_RE.test(state)) {
      htmlResponse(res, 400, renderGoogleResultHtml(false, "คำขอไม่ถูกต้อง", "รหัส state สำหรับเชื่อมต่อ Google ไม่ถูกต้อง กรุณากดจากในเกมใหม่อีกครั้ง"));
      return;
    }
    prunePendingGoogleAuth();
    if (pendingGoogleAuth.has(state)) {
      htmlResponse(res, 409, renderGoogleResultHtml(false, "รหัสเชื่อมต่อซ้ำ", "กรุณากลับไปกดปุ่มเข้าสู่ระบบ Google ในเกมใหม่อีกครั้ง"));
      return;
    }
    if (pendingGoogleAuth.size >= PENDING_GOOGLE_MAX) {
      htmlResponse(res, 503, renderGoogleResultHtml(false, "เซิร์ฟเวอร์มีคำขอหนาแน่น", "กรุณารอสักครู่แล้วลองกดเข้าสู่ระบบใหม่อีกครั้ง"));
      return;
    }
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
    const redirectUri = `${resolveCanonicalOrigin(req)}/auth/google/callback`;
    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", GOOGLE_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("prompt", "select_account");
    res.writeHead(302, {
      Location: authUrl.toString(),
      "Cache-Control": "no-store",
      ...securityHeaders(false),
    });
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
      const redirectUri = `${resolveCanonicalOrigin(req)}/auth/google/callback`;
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
          if (payload.aud !== GOOGLE_CLIENT_ID || !GOOGLE_ISSUERS.has(String(payload.iss || ""))) {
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
      jsonResponse(req, res, 400, { ok: false, pending: false, error: "Invalid state" }, { "Cache-Control": "no-store" });
      return;
    }
    prunePendingGoogleAuth();
    const entry = pendingGoogleAuth.get(state);
    if (!entry) {
      jsonResponse(req, res, 200, { ok: false, pending: false, expired: true, error: "หมดเวลาการเชื่อมต่อ Google กรุณากดลองใหม่อีกครั้ง" }, { "Cache-Control": "no-store" });
      return;
    }
    if (entry.pending) {
      jsonResponse(req, res, 200, { ok: true, pending: true }, { "Cache-Control": "no-store" });
      return;
    }
    pendingGoogleAuth.delete(state);
    jsonResponse(req, res, 200, {
      ok: Boolean(entry.ok),
      pending: false,
      token: entry.token || "",
      account: entry.account || null,
      characters: Array.isArray(entry.characters) ? entry.characters : [],
      error: entry.error || "",
    }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/servers" && req.method === "GET") {
    jsonResponse(req, res, 200, {
      ok: true,
      godotReady,
      servers: buildServersSnapshot(),
    });
    return;
  }

  if (urlPath === "/api/auth/register" && req.method === "POST") {
    const rl = checkRateLimit(`auth_register:${clientIp}`, 10, 60 * 60_000);
    if (!rl.allowed) {
      sendRateLimited(req, res, rl.retryAfterSec);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const rawUser = String(body.username || "").trim();
      const password = String(body.password || "");
      const recoveryHint = String(body.recovery_hint || "").trim().toLowerCase();
      if (!/^[a-zA-Z0-9_]{3,16}$/.test(rawUser)) {
        jsonResponse(req, res, 400, { ok: false, error: "ชื่อผู้ใช้ต้องเป็น a-z, A-Z, 0-9 หรือ _ ยาว 3–16 ตัวอักษร" }, { "Cache-Control": "no-store" });
        return;
      }
      if (password.length < 4 || password.length > 64) {
        jsonResponse(req, res, 400, { ok: false, error: "รหัสผ่านต้องยาว 4–64 ตัวอักษร" }, { "Cache-Control": "no-store" });
        return;
      }
      const db = readAccountsDb();
      const key = rawUser.toLowerCase();
      if (db.accounts[key]) {
        jsonResponse(req, res, 409, { ok: false, error: "ชื่อบัญชีนี้มีผู้ใช้งานแล้ว" }, { "Cache-Control": "no-store" });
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
        token_version: 1,
        created_at: new Date().toISOString(),
        characters: [],
      };
      writeAccountsDb(db);
      if (initialStatus === "pending") {
        jsonResponse(req, res, 201, {
          ok: true,
          pending: true,
          message: "สมัครสมาชิกสำเร็จ กรุณารอแอดมินอนุมัติบัญชีที่หน้า /admin ก่อนเข้าเล่น",
          account: { id: accountId, username: rawUser, status: "pending" },
        }, { "Cache-Control": "no-store" });
        return;
      }
      const token = signToken({ sub: key, id: accountId, tv: 1, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
      jsonResponse(req, res, 201, {
        ok: true,
        pending: false,
        token,
        account: { id: accountId, username: rawUser, status: "active", auth_provider: "password", created_at: db.accounts[key].created_at },
        characters: [],
      }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auth/login" && req.method === "POST") {
    const rl = checkRateLimit(`auth_login:${clientIp}`, 20, 15 * 60_000);
    if (!rl.allowed) {
      sendRateLimited(req, res, rl.retryAfterSec);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const rawUser = String(body.username || "").trim();
      const password = String(body.password || "");
      const db = readAccountsDb();
      const key = rawUser.toLowerCase();
      const acc = db.accounts[key];
      if (!acc || !verifyPassword(password, acc.password_hash)) {
        jsonResponse(req, res, 401, { ok: false, error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" }, { "Cache-Control": "no-store" });
        return;
      }
      if (acc.status === "pending") {
        jsonResponse(req, res, 403, { ok: false, error: "บัญชีนี้อยู่ระหว่างรอแอดมินกดอนุมัติ (/admin)" }, { "Cache-Control": "no-store" });
        return;
      }
      if (acc.status === "banned") {
        jsonResponse(req, res, 403, { ok: false, error: "บัญชีนี้ถูกระงับการใช้งาน" }, { "Cache-Control": "no-store" });
        return;
      }
      const token = signToken({
        sub: key,
        id: acc.id,
        tv: Number(acc.token_version || 1),
        exp: Date.now() + 1000 * 60 * 60 * 24 * 30,
      });
      jsonResponse(req, res, 200, {
        ok: true,
        token,
        account: { id: acc.id, username: acc.username, status: acc.status || "active", auth_provider: acc.auth_provider || "password", created_at: acc.created_at },
        characters: Array.isArray(acc.characters) ? acc.characters : [],
      }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auth/reset-password" && req.method === "POST") {
    const rl = checkRateLimit(`auth_reset:${clientIp}`, 5, 15 * 60_000);
    if (!rl.allowed) {
      sendRateLimited(req, res, rl.retryAfterSec);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const rawUser = String(body.username || "").trim();
      const hint = String(body.recovery_hint || "").trim().toLowerCase();
      const newPw = String(body.new_password || "");
      if (newPw.length < 4 || newPw.length > 64) {
        jsonResponse(req, res, 400, { ok: false, error: "รหัสผ่านใหม่ต้องยาว 4–64 ตัวอักษร" }, { "Cache-Control": "no-store" });
        return;
      }
      const db = readAccountsDb();
      const key = rawUser.toLowerCase();
      const acc = db.accounts[key];
      if (!acc) {
        jsonResponse(req, res, 404, { ok: false, error: "ไม่พบชื่อผู้ใช้นี้ในระบบ" }, { "Cache-Control": "no-store" });
        return;
      }
      if ((acc.auth_provider || "password") === "google") {
        jsonResponse(req, res, 400, { ok: false, error: "บัญชี Google กรุณารีเซ็ตรหัสผ่านผ่านบัญชี Google โดยตรง" }, { "Cache-Control": "no-store" });
        return;
      }
      if (acc.status === "banned") {
        jsonResponse(req, res, 403, { ok: false, error: "บัญชีนี้ถูกระงับการใช้งาน" }, { "Cache-Control": "no-store" });
        return;
      }
      const storedHint = String(acc.recovery_hint || "").trim().toLowerCase();
      if (!storedHint || !safeEqualSecret(hint, storedHint)) {
        jsonResponse(req, res, 403, { ok: false, error: "อีเมลหรือคำช่วยจำตอนสมัครไม่ตรงกัน" }, { "Cache-Control": "no-store" });
        return;
      }
      acc.password_hash = hashPassword(newPw);
      acc.token_version = Number(acc.token_version || 1) + 1;
      writeAccountsDb(db);
      jsonResponse(req, res, 200, { ok: true, message: "ตั้งรหัสผ่านใหม่สำเร็จ! สามารถเข้าสู่ระบบได้ทันที" }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auth/google" && req.method === "POST") {
    try {
      if (!GOOGLE_CLIENT_ID) {
        jsonResponse(req, res, 501, { ok: false, error: "ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID บนเซิร์ฟเวอร์ Render" }, { "Cache-Control": "no-store" });
        return;
      }
      const body = await readJsonBody(req);
      const idToken = String(body.id_token || "").trim();
      if (!idToken) {
        jsonResponse(req, res, 400, { ok: false, error: "ไม่พบ Google id_token" }, { "Cache-Control": "no-store" });
        return;
      }
      const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
      if (!verifyRes.ok) {
        jsonResponse(req, res, 401, { ok: false, error: "ยืนยันตัวตน Google Token ไม่สำเร็จ" }, { "Cache-Control": "no-store" });
        return;
      }
      const payload = await verifyRes.json();
      if (payload.aud !== GOOGLE_CLIENT_ID || !GOOGLE_ISSUERS.has(String(payload.iss || ""))) {
        jsonResponse(req, res, 401, { ok: false, error: "Google Client ID หรือ Issuer ไม่ตรงกับเซิร์ฟเวอร์" }, { "Cache-Control": "no-store" });
        return;
      }
      const result = upsertGoogleAccount(payload);
      if (!result.ok) {
        jsonResponse(req, res, result.status || 403, { ok: false, error: result.error }, { "Cache-Control": "no-store" });
        return;
      }
      jsonResponse(req, res, 200, {
        ok: true,
        token: result.token,
        account: result.account,
        characters: result.characters,
      }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/admin" && req.method === "GET") {
    if (!ADMIN_KEY) {
      htmlResponse(res, 503, renderAdminLoginHtml("เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า ADMIN_KEY ใน Render Environment Variables"));
      return;
    }
    const adminSession = verifyAdminSession(req);
    if (!adminSession) {
      htmlResponse(res, 200, renderAdminLoginHtml());
      return;
    }
    htmlResponse(res, 200, renderAdminHtml(adminSession.csrf, readAccountsDb()));
    return;
  }

  if (urlPath === "/admin/login" && req.method === "POST") {
    if (!ADMIN_KEY) {
      htmlResponse(res, 503, renderAdminLoginHtml("เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า ADMIN_KEY ใน Render Environment Variables"));
      return;
    }
    const rl = checkRateLimit(`admin_login:${clientIp}`, 10, 15 * 60_000);
    if (!rl.allowed) {
      htmlResponse(res, 429, renderAdminLoginHtml(`ลองเข้าสู่ระบบผิดเกินกำหนด กรุณารอ ${rl.retryAfterSec} วินาที`));
      return;
    }
    try {
      const body = await readFormOrJsonBody(req);
      const keyInput = String(body.key || "").trim();
      if (!safeEqualSecret(keyInput, ADMIN_KEY)) {
        htmlResponse(res, 401, renderAdminLoginHtml("รหัสผ่านแอดมินไม่ถูกต้อง"));
        return;
      }
      const { cookieValue } = issueAdminSession();
      const isHttps = resolveRequestOrigin(req).startsWith("https://");
      const cookieFlags = [
        `${ADMIN_COOKIE_NAME}=${cookieValue}`,
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        `Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`,
        ...(isHttps ? ["Secure"] : []),
      ].join("; ");
      res.writeHead(303, {
        Location: "/admin",
        "Set-Cookie": cookieFlags,
        "Cache-Control": "no-store",
        ...securityHeaders(false),
      });
      res.end();
    } catch (err) {
      htmlResponse(res, 400, renderAdminLoginHtml(err.message));
    }
    return;
  }

  if (urlPath === "/admin/logout" && req.method === "POST") {
    const isHttps = resolveRequestOrigin(req).startsWith("https://");
    const clearFlags = [
      `${ADMIN_COOKIE_NAME}=`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
      "Max-Age=0",
      ...(isHttps ? ["Secure"] : []),
    ].join("; ");
    res.writeHead(303, {
      Location: "/admin",
      "Set-Cookie": clearFlags,
      "Cache-Control": "no-store",
      ...securityHeaders(false),
    });
    res.end();
    return;
  }

  if (urlPath === "/api/admin/action" && req.method === "POST") {
    const rl = checkRateLimit(`admin_action:${clientIp}`, 10, 15 * 60_000);
    if (!rl.allowed) {
      sendRateLimited(req, res, rl.retryAfterSec, true);
      return;
    }
    const adminSession = verifyAdminSession(req);
    if (!adminSession) {
      jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบแอดมินใหม่อีกครั้ง" }, {}, true);
      return;
    }
    const csrfHeader = String(req.headers["x-admin-csrf"] || "").trim();
    if (!safeEqualSecret(csrfHeader, adminSession.csrf) || !isSameOriginAdminRequest(req)) {
      jsonResponse(req, res, 403, { ok: false, error: "การยืนยันความปลอดภัย (CSRF/Origin) ไม่ผ่าน" }, {}, true);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const dbKeyInput = String(body.account_key || "").trim().toLowerCase();
      const uname = String(body.username || "").trim().toLowerCase();
      const action = String(body.action || "").trim();
      const db = readAccountsDb();
      let resolvedKey = db.accounts[dbKeyInput] ? dbKeyInput : (db.accounts[uname] ? uname : "");
      if (!resolvedKey && uname) {
        const found = Object.entries(db.accounts).find(([, a]) => String(a && a.username || "").toLowerCase() === uname);
        if (found) resolvedKey = found[0];
      }
      const acc = resolvedKey ? db.accounts[resolvedKey] : null;
      if (!acc) {
        jsonResponse(req, res, 404, { ok: false, error: "ไม่พบผู้ใช้" }, {}, true);
        return;
      }
      if (action === "approve") {
        acc.status = "active";
      } else if (action === "ban") {
        acc.status = "banned";
        acc.token_version = Number(acc.token_version || 1) + 1;
      } else if (action === "revoke_sessions") {
        acc.token_version = Number(acc.token_version || 1) + 1;
      } else if (action === "delete") {
        delete db.accounts[resolvedKey];
        writeAccountsDb(db);
        jsonResponse(req, res, 200, { ok: true, message: `ลบบัญชี ${acc.username} สำเร็จ` }, {}, true);
        return;
      } else if (action === "reset_password") {
        const npw = String(body.new_password || "");
        if (npw.length < 4 || npw.length > 64) {
          jsonResponse(req, res, 400, { ok: false, error: "รหัสผ่านใหม่ต้องยาว 4–64 ตัวอักษร" }, {}, true);
          return;
        }
        acc.password_hash = hashPassword(npw);
        acc.token_version = Number(acc.token_version || 1) + 1;
      } else {
        jsonResponse(req, res, 400, { ok: false, error: "คำสั่งไม่ถูกต้อง" }, {}, true);
        return;
      }
      writeAccountsDb(db);
      jsonResponse(req, res, 200, { ok: true, message: `อัปเดตบัญชี ${acc.username} (${action}) สำเร็จ` }, {}, true);
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, {}, true);
    }
    return;
  }

  if (urlPath === "/api/characters" && req.method === "GET") {
    const db = readAccountsDb();
    const acc = getBearerAccount(req, db);
    if (!acc) {
      jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" }, { "Cache-Control": "no-store" });
      return;
    }
    jsonResponse(req, res, 200, { ok: true, characters: Array.isArray(acc.characters) ? acc.characters : [] }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/characters" && req.method === "POST") {
    try {
      const db = readAccountsDb();
      const acc = getBearerAccount(req, db);
      if (!acc) {
        jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" }, { "Cache-Control": "no-store" });
        return;
      }
      const body = await readJsonBody(req);
      const slotIdx = Number(body.slot_index);
      const displayName = String(body.display_name || "").replace(/[\x00-\x1f\x7f]/g, "").trim();
      const heroClass = String(body.hero_class || "muaythai").trim().toLowerCase();
      const serverIdRaw = String(body.server_id || "suwannaphum").trim().toLowerCase();
      if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx > 2) {
        jsonResponse(req, res, 400, { ok: false, error: "ช่องตัวละครไม่ถูกต้อง (0-2)" });
        return;
      }
      if (displayName.length < 2 || displayName.length > 20 || /[<>]/.test(displayName)) {
        jsonResponse(req, res, 400, { ok: false, error: "ชื่อตัวละครต้องยาว 2–20 ตัวอักษร และไม่มีอักขระพิเศษ < >" });
        return;
      }
      if (!ALLOWED_HERO_CLASSES.has(heroClass)) {
        jsonResponse(req, res, 400, { ok: false, error: "อาชีพตัวละครไม่ถูกต้อง" });
        return;
      }
      const serverId = ALLOWED_SERVER_IDS.has(serverIdRaw) ? serverIdRaw : "suwannaphum";
      const parsedLevel = Number(body.level);
      const level = Number.isFinite(parsedLevel) ? Math.min(99, Math.max(1, Math.trunc(parsedLevel))) : 1;
      const parsedGold = Number(body.gold);
      const gold = Number.isFinite(parsedGold) ? Math.min(999999999, Math.max(0, Math.trunc(parsedGold))) : 500;

      if (!Array.isArray(acc.characters)) acc.characters = [];
      const existingSlot = acc.characters.find((c) => Number(c.slot_index) === slotIdx);
      const rawCharId = String(body.character_id || "").trim();
      const charId = existingSlot && existingSlot.character_id
        ? String(existingSlot.character_id)
        : (CHAR_ID_RE.test(rawCharId) ? rawCharId : crypto.randomBytes(16).toString("hex"));

      const entry = {
        slot_index: slotIdx,
        character_id: charId,
        display_name: displayName,
        hero_class: heroClass,
        server_id: serverId,
        level,
        gold,
        updated_at: new Date().toISOString(),
      };
      acc.characters = acc.characters.filter((c) => Number(c.slot_index) !== slotIdx);
      acc.characters.push(entry);
      acc.characters.sort((a, b) => Number(a.slot_index) - Number(b.slot_index));
      writeAccountsDb(db);
      jsonResponse(req, res, 200, { ok: true, character: entry, characters: acc.characters }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath.startsWith("/api/characters/") && req.method === "DELETE") {
    const db = readAccountsDb();
    const acc = getBearerAccount(req, db);
    if (!acc) {
      jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" }, { "Cache-Control": "no-store" });
      return;
    }
    const slotIdx = Number(urlPath.slice("/api/characters/".length));
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx > 2) {
      jsonResponse(req, res, 400, { ok: false, error: "ช่องตัวละครไม่ถูกต้อง" });
      return;
    }
    acc.characters = (Array.isArray(acc.characters) ? acc.characters : []).filter(
      (c) => Number(c.slot_index) !== slotIdx
    );
    writeAccountsDb(db);
    jsonResponse(req, res, 200, { ok: true, characters: acc.characters }, { "Cache-Control": "no-store" });
    return;
  }

  const filePath = safeResolveStatic(req.url);
  if (!filePath) {
    if (urlPath === "/" || urlPath === "/index.html") {
      htmlResponse(res, 200, renderStatusHtml(req));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...securityHeaders(false) });
    res.end("404 Not Found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  const headers = {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    ...securityHeaders(false),
    ...getCorsHeaders(req, false),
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
