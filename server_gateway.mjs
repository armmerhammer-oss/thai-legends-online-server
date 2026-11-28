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

function renderStatusHtml(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "https");
  const host = String(req.headers.host || `localhost:${PORT}`);
  const originUrl = `${proto}://${host}`;
  const webClientUrl = String(process.env.WEB_CLIENT_URL || "").trim();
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
    .card { max-width:560px; width:100%; background:#17120e; border:1px solid #c99c46; border-radius:12px; padding:24px 28px; box-shadow:0 20px 60px rgba(0,0,0,.6); }
    h1 { margin:0 0 8px; font-size:22px; color:#fde68a; }
    .badge { display:inline-block; padding:4px 10px; border-radius:999px; background:#143622; color:#6ee7b7; border:1px solid #10b981; font-size:12px; font-weight:600; margin-bottom:16px; }
    p { line-height:1.6; color:#dfd4be; font-size:14px; }
    .box { background:#0b0907; border:1px solid #594423; border-radius:8px; padding:12px 14px; font-family:monospace; color:#fef08a; font-size:13px; word-break:break-all; margin:12px 0; }
    a.btn { display:inline-block; margin-top:10px; padding:10px 16px; border-radius:8px; background:#b45309; color:#fff8e0; text-decoration:none; font-weight:600; font-size:14px; }
    ul { margin:10px 0 0; padding-left:18px; color:#cbbda4; font-size:13px; line-height:1.7; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">ONLINE · พร้อมเชื่อมต่อ</div>
    <h1>Thai Legends Online · Cloud Gateway</h1>
    <p>เซิร์ฟเวอร์ระบบ Login / สมัครสมาชิก / รายชื่อเซิร์ฟเวอร์ และฐานข้อมูลตัวละครกำลังทำงานปกติ (จำนวนบัญชีในระบบตอนนี้: <b>${accountCount}</b>)</p>
    <p>นำลิงก์ด้านล่างไปใส่ที่ปุ่ม <b>⚙ ตั้งค่า VPS</b> ในหน้า Login ของตัวเกม Windows (<code>ThaiLegendsOnline.exe</code>):</p>
    <div class="box">${originUrl}</div>
    ${webClientUrl ? `<a class="btn" href="${webClientUrl}">เข้าเล่นผ่านเบราว์เซอร์</a>` : ""}
    <ul>
      <li>สถานะระบบ: <a href="/healthz" style="color:#fde68a">/healthz</a></li>
      <li>รายชื่อเซิร์ฟเวอร์: <a href="/api/servers" style="color:#fde68a">/api/servers</a></li>
    </ul>
  </div>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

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
      db.accounts[key] = {
        id: accountId,
        username: rawUser,
        password_hash: hashPassword(password),
        created_at: new Date().toISOString(),
        characters: [],
      };
      writeAccountsDb(db);
      const token = signToken({ sub: key, id: accountId, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
      jsonResponse(res, 201, {
        ok: true,
        token,
        account: { id: accountId, username: rawUser, created_at: db.accounts[key].created_at },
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
      const token = signToken({ sub: acc.username.toLowerCase(), id: acc.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
      jsonResponse(res, 200, {
        ok: true,
        token,
        account: { id: acc.id, username: acc.username, created_at: acc.created_at },
        characters: Array.isArray(acc.characters) ? acc.characters : [],
      });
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
      const html = renderStatusHtml(req);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html),
        "Cache-Control": "no-cache",
      });
      res.end(html);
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
