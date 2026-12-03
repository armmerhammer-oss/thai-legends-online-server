import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { renderAdminDashboardHtml, GM_ITEM_CATALOG, GM_TELEPORT_ZONES } from "./admin_panel.mjs";
import { handleRealmUpgrade } from "./realm_ws.mjs";
import { createRealmSim, getWeeklyEventState } from "./realm_sim.mjs";
import { createEconomyStore } from "./db/economy_store.mjs";
import { createMarketplaceService } from "./economy/marketplace.mjs";
import { createDirectTradeService } from "./economy/direct_trade.mjs";
import { createDiamondShopService } from "./economy/diamond_shop.mjs";

export function createGatewayApp(options = {}) {
const PORT = Number(options.port ?? process.env.PORT ?? 10000);
const HOST = String(options.host ?? process.env.HOST ?? "0.0.0.0");
const GODOT_WS_PORT = Number(options.godotWsPort ?? process.env.GODOT_WS_PORT ?? 24565);
const GODOT_BIN = String(options.godotBin ?? process.env.GODOT_BIN ?? "");
const GODOT_PCK = String(options.godotPck ?? process.env.GODOT_PCK ?? "");
const WEB_DIR = path.resolve(
  options.webDir || process.env.WEB_DIR || path.join(process.cwd(), "ThaiLegendsOnline_Web")
);
const DATA_DIR = path.resolve(options.dataDir || process.env.DATA_DIR || path.join(process.cwd(), "data"));
const DATABASE_URL = String(options.databaseUrl ?? process.env.DATABASE_URL ?? "").trim();
const ACCOUNTS_PATH = path.join(DATA_DIR, "accounts.json");
const SERVER_STATE_PATH = path.join(DATA_DIR, "server_state.json");
const GM_AUDIT_PATH = path.join(DATA_DIR, "gm_audit.json");
const SECRET_KEY_PATH = path.join(DATA_DIR, "secret.key");
const ENABLE_GAME_SPAWN = (options.spawnGodot ?? process.env.SPAWN_GODOT_SERVER) !== "0" && Boolean(GODOT_BIN);
const GOOGLE_CLIENT_ID = String(options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? "").trim();
const GOOGLE_CLIENT_SECRET = String(options.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "").trim();
const EMAIL_PROVIDER_KEY = String(options.emailProviderKey ?? process.env.EMAIL_PROVIDER_KEY ?? "").trim();
const PAYMENT_WEBHOOK_SECRET = String(options.paymentWebhookSecret ?? process.env.PAYMENT_WEBHOOK_SECRET ?? "").trim();
const APP_ENV = String(options.appEnv ?? process.env.APP_ENV ?? process.env.NODE_ENV ?? "development").trim().toLowerCase();
const EXPOSE_DEV_OTP = Boolean(options.exposeTestOtp) || (!EMAIL_PROVIDER_KEY && APP_ENV !== "production");
const REQUIRE_ADMIN_APPROVAL_ENV = process.env.REQUIRE_ADMIN_APPROVAL === "1";
const ADMIN_KEY = String(options.adminKey ?? process.env.ADMIN_KEY ?? "").trim();
const PUBLIC_BASE_URL = String(options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");

const ALLOWED_HERO_CLASSES = new Set(["muaythai", "swordsman", "archer", "mage", "brahmin"]);
const ALLOWED_SERVER_IDS = new Set(["suwannaphum", "himmapan", "local", "sukhothai", "ayutthaya"]);
const ADMIN_ONLY_GM_ACTIONS = new Set([
  "delete",
  "reset_password",
  "set_role",
  "block_ip",
  "unblock_ip",
  "clear_broadcasts",
]);
const VALID_ITEM_IDS = new Set(GM_ITEM_CATALOG.map((it) => it.id));
const ZONE_MAP = new Map(GM_TELEPORT_ZONES.map((z) => [z.id, z]));
const ALLOWED_EXACT_ORIGINS = new Set([
  "https://armmer1141-thai-legends-online.static.hf.space",
  "https://armmer1141-thai-legends-threejs.static.hf.space",
  "https://thai-legends-online-server.onrender.com",
  "https://huggingface.co",
]);
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const GOOGLE_STATE_RE = /^[a-zA-Z0-9_-]{12,64}$/;
const CHAR_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const GIFT_CODE_RE = /^[A-Z0-9_]{3,24}$/;
const ADMIN_COOKIE_NAME = "tlo_admin_session";
const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const RATE_LIMIT_MAX_BUCKETS = 5000;
const PENDING_GOOGLE_MAX = 500;
const ONLINE_WINDOW_MS = 3 * 60 * 1000;

const pendingGoogleAuth = new Map();
const rateLimitBuckets = new Map();

fs.mkdirSync(DATA_DIR, { recursive: true });
const store = createEconomyStore({ dataDir: DATA_DIR, databaseUrl: DATABASE_URL });
const marketplace = createMarketplaceService(store);
const directTrade = createDirectTradeService(store);
const diamondShop = createDiamondShopService(store);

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

function atomicWriteJson(filePath, obj) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function defaultServerState() {
  return {
    maintenance: false,
    maintenance_message: "เซิร์ฟเวอร์กำลังปิดปรับปรุงชั่วคราว กรุณาลองใหม่อีกครั้ง",
    require_approval: REQUIRE_ADMIN_APPROVAL_ENV,
    motd: "ยินดีต้อนรับสู่ไทยเลเจนด์ออนไลน์! พิมพ์ /code เพื่อรับไอเทมโค้ด",
    exp_rate: 1.0,
    drop_rate: 1.0,
    event_name: "",
    broadcasts: [],
    chat_log: [],
    ip_blacklist: [],
    security_alerts: [],
    gift_codes: Object.create(null),
  };
}

function readServerState() {
  const def = defaultServerState();
  try {
    if (!fs.existsSync(SERVER_STATE_PATH)) return def;
    const raw = JSON.parse(fs.readFileSync(SERVER_STATE_PATH, "utf8"));
    if (!raw || typeof raw !== "object") return def;
    const cleanCodes = Object.create(null);
    if (raw.gift_codes && typeof raw.gift_codes === "object") {
      for (const [k, v] of Object.entries(raw.gift_codes)) {
        if (k !== "__proto__" && k !== "constructor" && k !== "prototype" && v && typeof v === "object") {
          cleanCodes[k] = v;
        }
      }
    }
    return {
      ...def,
      maintenance: Boolean(raw.maintenance),
      maintenance_message: String(raw.maintenance_message || def.maintenance_message).slice(0, 200),
      require_approval: raw.require_approval === undefined ? REQUIRE_ADMIN_APPROVAL_ENV : Boolean(raw.require_approval),
      motd: String(raw.motd || def.motd).slice(0, 200),
      exp_rate: Math.min(10, Math.max(0.5, Number(raw.exp_rate || 1.0))),
      drop_rate: Math.min(10, Math.max(0.5, Number(raw.drop_rate || 1.0))),
      event_name: String(raw.event_name || "").slice(0, 80),
      broadcasts: Array.isArray(raw.broadcasts) ? raw.broadcasts.slice(-20) : [],
      chat_log: Array.isArray(raw.chat_log) ? raw.chat_log.slice(-100) : [],
      ip_blacklist: Array.isArray(raw.ip_blacklist) ? raw.ip_blacklist.slice(0, 200) : [],
      security_alerts: Array.isArray(raw.security_alerts) ? raw.security_alerts.slice(0, 200) : [],
      gift_codes: cleanCodes,
    };
  } catch (err) {
    console.error(`[server-state] Read failed: ${err.message}`);
    return def;
  }
}

function writeServerState(st) {
  atomicWriteJson(SERVER_STATE_PATH, st);
  void store.saveKvSnapshot?.("server_state", st);
}

function readGmAudit() {
  try {
    if (!fs.existsSync(GM_AUDIT_PATH)) return { entries: [] };
    const parsed = JSON.parse(fs.readFileSync(GM_AUDIT_PATH, "utf8"));
    if (parsed && Array.isArray(parsed.entries)) return parsed;
  } catch {}
  return { entries: [] };
}

function recordGmAudit(action, target, detail) {
  const audit = readGmAudit();
  audit.entries.unshift({
    id: crypto.randomBytes(6).toString("hex"),
    action: String(action || ""),
    target: String(target || "-"),
    detail: String(detail || "").slice(0, 240),
    created_at: new Date().toISOString(),
  });
  audit.entries = audit.entries.slice(0, 500);
  atomicWriteJson(GM_AUDIT_PATH, audit);
}

function recordSecurityAlert(type, ip, detail) {
  const st = readServerState();
  st.security_alerts.unshift({
    id: crypto.randomBytes(6).toString("hex"),
    type: String(type || "alert"),
    ip: String(ip || "-"),
    detail: String(detail || "").slice(0, 200),
    created_at: new Date().toISOString(),
  });
  st.security_alerts = st.security_alerts.slice(0, 200);
  writeServerState(st);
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
  atomicWriteJson(ACCOUNTS_PATH, db);
  void store.saveKvSnapshot?.("accounts_db", db);
}

function checkAutoUnban(acc, db) {
  if (!acc) return false;
  if (acc.status === "banned" && Number(acc.ban_until || 0) > 0 && Date.now() > Number(acc.ban_until)) {
    acc.status = "active";
    acc.ban_until = 0;
    acc.ban_reason = "";
    writeAccountsDb(db);
    return true;
  }
  return false;
}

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
  if (options.disableRateLimit) return { allowed: true, retryAfterSec: 0 };
  const now = Date.now();
  if (rateLimitBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
    for (const [k, v] of rateLimitBuckets.entries()) {
      if (!v || now > v.resetAt) rateLimitBuckets.delete(k);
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
    if (!v || now > Number(v.expiresAt || 0)) pendingGoogleAuth.delete(k);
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
  return PUBLIC_BASE_URL || resolveRequestOrigin(req);
}

function isOriginAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_EXACT_ORIGINS.has(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

function getCorsHeaders(req, isAdminRoute = false) {
  if (isAdminRoute) return {};
  const origin = String(req.headers.origin || "").trim();
  if (!origin || !isOriginAllowed(origin)) return { Vary: "Origin" };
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
  if (origin) return origin === expectedOrigin || (PUBLIC_BASE_URL && origin === PUBLIC_BASE_URL);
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

function hashOtpCode(code) {
  return crypto.createHash("sha256").update(`${SESSION_SECRET}:otp:${String(code || "")}`).digest("hex");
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
  checkAutoUnban(acc, db);
  if ((acc.status || "active") !== "active") return null;
  if (Number(claims.tv || 1) !== Number(acc.token_version || 1)) return null;
  if (acc.active_session_id && claims.sid !== acc.active_session_id) {
    return { sessionReplaced: true };
  }
  return { acc, key, claims };
}

function requireBearer(req, res, db, expiredMsg = "กรุณาเข้าสู่ระบบใหม่อีกครั้ง") {
  const b = getBearerAccount(req, db);
  if (!b) {
    jsonResponse(req, res, 401, { ok: false, kicked: true, error: expiredMsg }, { "Cache-Control": "no-store" });
    return null;
  }
  if (b.sessionReplaced) {
    jsonResponse(req, res, 401, { ok: false, kicked: true, session_replaced: true, error: "บัญชีนี้ถูกเข้าสู่ระบบจากอุปกรณ์อื่นแล้ว" }, { "Cache-Control": "no-store" });
    return null;
  }
  return b;
}

function resolveEconomyIds(bearer, body = {}, searchParams = null) {
  const rawSrv = String(body.server_id || searchParams?.get("server_id") || "sukhothai").trim().toLowerCase();
  const serverId = ALLOWED_SERVER_IDS.has(rawSrv) ? rawSrv : "sukhothai";
  const rawChar = String(body.char_id || body.character_id || searchParams?.get("char_id") || "").trim();
  const slotFallback = Array.isArray(bearer?.acc?.characters) && bearer.acc.characters[0]?.character_id
    ? String(bearer.acc.characters[0].character_id)
    : `${bearer.key}_${serverId}_0`;
  const charId = CHAR_ID_RE.test(rawChar) ? rawChar : (rawChar || slotFallback);
  return { serverId, charId };
}

function getIdempotencyKey(req, body = {}) {
  const k = String(body.idempotency_key || req.headers["idempotency-key"] || "").trim();
  return k ? k.slice(0, 96) : "";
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
    const out = {};
    for (const [k, v] of new URLSearchParams(raw).entries()) out[k] = v;
    return out;
  }
  try {
    return JSON.parse(raw);
  } catch {
    const out = {};
    for (const [k, v] of new URLSearchParams(raw).entries()) out[k] = v;
    return out;
  }
}

function upsertGoogleAccount(payload, clientIp) {
  const sub = String(payload && payload.sub || "").trim();
  if (!sub) return { ok: false, status: 400, error: "ไม่พบรหัสผู้ใช้ Google (sub)" };
  const iss = String(payload && payload.iss || "").trim();
  if (iss && !GOOGLE_ISSUERS.has(iss)) {
    return { ok: false, status: 401, error: "แหล่งออกโทเคน Google (iss) ไม่ถูกต้อง" };
  }
  const emailVerified = payload && (payload.email_verified === true || payload.email_verified === "true");
  if (!emailVerified) return { ok: false, status: 401, error: "อีเมลบัญชี Google ยังไม่ได้รับการยืนยัน" };

  const st = readServerState();
  const db = readAccountsDb();
  const key = `google_${sub.toLowerCase()}`;
  if (!db.accounts[key]) {
    const emailRaw = String(payload.email || "");
    const sanitized = emailRaw.split("@")[0].replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 16);
    const displayHandle = sanitized || `g_${sub.slice(0, 10)}`;
    db.accounts[key] = {
      id: crypto.randomUUID(),
      username: displayHandle,
      email: emailRaw.toLowerCase(),
      email_verified: true,
      recovery_hint: emailRaw.toLowerCase(),
      auth_provider: "google",
      role: "player",
      status: st.require_approval ? "pending" : "active",
      token_version: 1,
      last_ip: clientIp || "",
      created_at: new Date().toISOString(),
      characters: [],
      mailbox: [],
      pending_commands: [],
    };
    writeAccountsDb(db);
  }
  const acc = db.accounts[key];
  checkAutoUnban(acc, db);
  if (st.maintenance && (acc.role || "player") !== "gm") {
    return { ok: false, status: 503, error: st.maintenance_message };
  }
  if (acc.status === "pending") return { ok: false, status: 403, error: "บัญชี Google นี้อยู่ระหว่างรอแอดมินอนุมัติ (/admin)" };
  if (acc.status === "banned") {
    return { ok: false, status: 403, error: `บัญชี Google นี้ถูกระงับการใช้งาน${acc.ban_reason ? " (" + acc.ban_reason + ")" : ""}` };
  }
  acc.email_verified = true;
  const sid = crypto.randomBytes(8).toString("hex");
  acc.active_session_id = sid;
  acc.last_ip = clientIp || acc.last_ip || "";
  writeAccountsDb(db);
  const token = signToken({
    sub: key,
    id: acc.id,
    tv: Number(acc.token_version || 1),
    sid,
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
      role: acc.role || "player",
      auth_provider: acc.auth_provider || "google",
      email_verified: true,
    },
    characters: Array.isArray(acc.characters) ? acc.characters : [],
  };
}

function buildAdminSnapshot() {
  const db = readAccountsDb();
  const srv = readServerState();
  const audit = readGmAudit();
  const now = Date.now();
  const economy = store.getEconomyTelemetry();

  let totalCharacters = 0;
  let pendingCount = 0;
  let bannedCount = 0;
  let mutedCount = 0;
  let totalGold = 0;

  const accounts = Object.entries(db.accounts || {}).map(([dbKey, acc]) => {
    checkAutoUnban(acc, db);
    const chars = Array.isArray(acc.characters) ? acc.characters : [];
    totalCharacters += chars.length;
    if (acc.status === "pending") pendingCount += 1;
    if (acc.status === "banned") bannedCount += 1;
    if (Number(acc.mute_until || 0) > now) mutedCount += 1;
    for (const c of chars) totalGold += Math.max(0, Number(c.gold || 0));
    const lastSeenMs = acc.last_seen_at ? Date.parse(acc.last_seen_at) : 0;
    const online = Boolean(lastSeenMs && now - lastSeenMs < ONLINE_WINDOW_MS && (acc.status || "active") === "active");
    const mailbox = Array.isArray(acc.mailbox) ? acc.mailbox : [];
    return {
      dbKey,
      id: acc.id,
      username: acc.username || dbKey,
      email: acc.email || "",
      email_verified: Boolean(acc.email_verified),
      recovery_hint: acc.recovery_hint || "",
      auth_provider: acc.auth_provider || "password",
      role: acc.role || "player",
      status: acc.status || "active",
      ban_reason: acc.ban_reason || "",
      ban_until: Number(acc.ban_until || 0),
      mute_until: Number(acc.mute_until || 0),
      last_ip: acc.last_ip || "",
      last_seen_at: acc.last_seen_at || "",
      created_at: acc.created_at || "",
      online,
      live_state: acc.live_state || {},
      characters: chars,
      pendingMailCount: mailbox.filter((m) => !m.claimed).length,
    };
  });

  accounts.sort((a, b) => Number(b.online) - Number(a.online));
  const giftCodes = Object.values(srv.gift_codes || {});

  return {
    serverState: srv,
    accounts,
    giftCodes,
    economy,
    audit: Array.isArray(audit.entries) ? audit.entries.slice(0, 150) : [],
    stats: {
      totalAccounts: accounts.length,
      totalCharacters,
      pendingCount,
      bannedCount,
      mutedCount,
      totalGold: Math.max(totalGold, Number(economy?.circulatingGold || 0)),
      uptimeSec: Math.floor(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    },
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
  if (GODOT_PCK && fs.existsSync(GODOT_PCK)) args.push("--main-pack", GODOT_PCK);
  else if (process.env.GODOT_PROJECT_DIR) args.push("--path", process.env.GODOT_PROJECT_DIR);
  args.push("--script", "res://scripts/dedicated_server_bootstrap.gd", "--", "--dedicated-server", "--session-server", "--transport=ws", `--port=${GODOT_WS_PORT}`, "--max-clients=32");
  godotProc = spawn(GODOT_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
  godotProc.stdout.on("data", (chunk) => {
    const text = chunk.toString();
    process.stdout.write(`[godot] ${text}`);
    if (text.includes("DEDICATED_SERVER_READY")) godotReady = true;
  });
  godotProc.stderr.on("data", (chunk) => process.stderr.write(`[godot-err] ${chunk.toString()}`));
  godotProc.on("exit", () => { godotReady = false; setTimeout(startGodotServer, 3000); });
}

function buildServersSnapshot() {
  const snap = buildAdminSnapshot();
  const onlineN = Math.max(activeSockets, snap.accounts.filter((a) => a.online).length);
  const loadStatus = snap.serverState.maintenance ? "ปิดปรับปรุง" : (onlineN >= 24 ? "หนาแน่น" : onlineN >= 8 ? "ปกติ" : "ว่าง");
  return [
    {
      id: "suwannaphum",
      name: "สุวรรณภูมิ (Official · แนะนำ)",
      region: "Asia / Cloud VPS",
      online_players: onlineN,
      max_players: 32,
      status: godotReady ? loadStatus : "กำลังเริ่มระบบ",
      ws_path: "/ws",
      recommended: true,
      channels: [
        { id: "ch1", name: "CH.1 ตลาดบ้านศิลา", players: onlineN, max: 32, status: loadStatus, mode: "dedicated" },
        { id: "ch2", name: "CH.2 ลานฝึกหิมพานต์", players: Math.max(0, Math.floor(onlineN / 2)), max: 32, status: "ว่าง", mode: "dedicated" },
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
      status: snap.serverState.maintenance ? "ปิดปรับปรุง" : "ว่าง",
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
  try { rel = decodeURIComponent(cleanUrl); } catch { return null; }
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
  return `<!doctype html><html lang="th"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(title)} · Thai Legends Online</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0d0a08;color:#f7edd4;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}.card{max-width:480px;width:100%;background:#17120e;border:1px solid #c99c46;border-radius:12px;padding:24px 28px;text-align:center}.badge{display:inline-block;padding:4px 12px;border-radius:999px;background:${badgeBg};color:${badgeColor};border:1px solid ${badgeBorder};font-size:12px;font-weight:600;margin-bottom:14px}h1{margin:0 0 10px;font-size:20px;color:#fde68a}p{line-height:1.6;color:#dfd4be;font-size:14px;margin:0 0 18px}button{padding:10px 18px;border-radius:8px;background:#b45309;color:#fff8e0;border:1px solid #f59e0b;font-weight:600;font-size:14px;cursor:pointer}</style></head><body><div class="card"><div class="badge">${badgeText}</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p><button onclick="window.close()">ปิดหน้าต่างนี้</button></div>${autoCloseScript}</body></html>`;
}

function renderStatusHtml(req) {
  const originUrl = resolveCanonicalOrigin(req);
  const webClientUrl = String(process.env.WEB_CLIENT_URL || "https://armmer1141-thai-legends-online.static.hf.space/").trim();
  const db = readAccountsDb();
  const accountCount = Object.keys(db.accounts || {}).length;
  return `<!doctype html><html lang="th"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Thai Legends Online · Cloud Auth & Server Gateway</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0d0a08;color:#f7edd4;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}.card{max-width:580px;width:100%;background:#17120e;border:1px solid #c99c46;border-radius:12px;padding:24px 28px}h1{margin:0 0 8px;font-size:22px;color:#fde68a}.badge{display:inline-block;padding:4px 10px;border-radius:999px;background:#143622;color:#6ee7b7;border:1px solid #10b981;font-size:12px;font-weight:600;margin-bottom:16px}p{line-height:1.6;color:#dfd4be;font-size:14px}.box{background:#0b0907;border:1px solid #594423;border-radius:8px;padding:12px 14px;font-family:monospace;color:#fef08a;font-size:13px;word-break:break-all;margin:12px 0}a.btn{display:inline-block;margin-top:10px;margin-right:8px;padding:10px 16px;border-radius:8px;background:#b45309;color:#fff8e0;text-decoration:none;font-weight:600;font-size:14px}a.btn.sec{background:#1e293b;border:1px solid #475569}ul{margin:14px 0 0;padding-left:18px;color:#cbbda4;font-size:13px;line-height:1.7}</style></head><body><div class="card"><div class="badge">ONLINE · พร้อมเชื่อมต่อ</div><h1>Thai Legends Online · Cloud Gateway</h1><p>เซิร์ฟเวอร์ระบบ Login / GM Command Center / Live Sync กำลังทำงานปกติ (จำนวนบัญชีที่สมัครแล้ว: <b>${accountCount}</b>)</p><div class="box">${escapeHtml(originUrl)}</div><a class="btn" href="${escapeHtml(webClientUrl)}" target="_blank">เข้าเล่นผ่านเว็บ</a><a class="btn sec" href="/admin">เข้าศูนย์บัญชาการ GM (/admin)</a><ul><li>สถานะระบบ: <a href="/healthz" style="color:#fde68a">/healthz</a></li><li>รายชื่อเซิร์ฟเวอร์: <a href="/api/servers" style="color:#fde68a">/api/servers</a></li><li>นโยบายความเป็นส่วนตัว: <a href="/privacy" style="color:#fde68a">/privacy</a> · เงื่อนไขการใช้งาน: <a href="/terms" style="color:#fde68a">/terms</a></li></ul></div></body></html>`;
}

function renderLegalHtml(kind) {
  const isPrivacy = kind === "privacy";
  const title = isPrivacy ? "Privacy Policy · นโยบายความเป็นส่วนตัว" : "Terms of Service · ข้อกำหนดการใช้งาน";
  const body = isPrivacy
    ? `<h2>การเก็บและใช้งานข้อมูล · Data Usage</h2><p>Thai Legends Online เก็บข้อมูลเท่าที่จำเป็นสำหรับการยืนยันตัวตนและการบันทึกตัวละครในเกม ได้แก่ ชื่อบัญชี อีเมล/คำช่วยจำ และข้อมูลตัวละคร</p><p>สำหรับ Google Sign-In ระบบร้องขอเฉพาะสิทธิ์พื้นฐาน <code>openid</code>, <code>email</code> และ <code>profile</code> เท่านั้น ไม่มีการส่งต่อข้อมูลให้บุคคลที่สาม</p><p>ติดต่อผู้พัฒนา: <code>armmerhammer@gmail.com</code></p>`
    : `<h2>ข้อกำหนดการให้บริการ · Service Terms</h2><ul><li>ห้ามใช้บอท โปรแกรมโกง หรือโจมตีเซิร์ฟเวอร์</li><li>ผู้ดูแลระบบและ GM มีสิทธิ์ระงับบัญชีหรือปิดแชทผู้ที่ละเมิดกฎ</li></ul><p>ติดต่อ: <code>armmerhammer@gmail.com</code></p>`;
  const webClientUrl = String(process.env.WEB_CLIENT_URL || "https://armmer1141-thai-legends-online.static.hf.space/").trim();
  return `<!doctype html><html lang="th"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(title)} · Thai Legends Online</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0d0a08;color:#f7edd4;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}.card{max-width:680px;width:100%;background:#17120e;border:1px solid #c99c46;border-radius:12px;padding:28px 32px}h1{margin:0 0 12px;font-size:22px;color:#fde68a}h2{margin:18px 0 8px;font-size:16px;color:#f5d78e}p,li{line-height:1.7;color:#dfd4be;font-size:14px}code{background:#0b0907;padding:2px 6px;border-radius:4px;color:#fef08a}a.btn{display:inline-block;margin-top:16px;padding:9px 16px;border-radius:8px;background:#b45309;color:#fff8e0;text-decoration:none;font-weight:600;font-size:13px}</style></head><body><div class="card"><h1>Thai Legends Online · ${escapeHtml(title)}</h1>${body}<a class="btn" href="${escapeHtml(webClientUrl)}">กลับไปหน้าเกม</a></div></body></html>`;
}

function renderAdminLoginHtml(errorMessage = "") {
  const errHtml = errorMessage
    ? `<p style="color:#fda4af;background:#3b1219;border:1px solid #f43f5e;padding:8px 12px;border-radius:8px;font-size:13px">${escapeHtml(errorMessage)}</p>`
    : "";
  return `<!doctype html><html lang="th"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>GM Login · Thai Legends Online</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0d0a08;color:#fde68a;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}.card{width:100%;max-width:380px;background:#17120e;border:1px solid #c99c46;padding:24px 26px;border-radius:12px}h2{margin:0 0 8px;font-size:20px}p{margin:0 0 14px;color:#dfd4be;font-size:13px}input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #7c5f2b;background:#0b0907;color:#fef08a;font-size:14px;margin-bottom:12px}button{width:100%;padding:10px 14px;border-radius:8px;background:#b45309;color:#fff8e0;border:1px solid #f59e0b;font-weight:600;font-size:14px;cursor:pointer}</style></head><body><form class="card" method="POST" action="/admin/login"><h2>GM Command Center</h2><p>กรอกรหัสผ่านผู้ดูแลระบบ (ADMIN_KEY)</p>${errHtml}<input name="key" type="password" placeholder="รหัสแอดมิน" autocomplete="current-password" required /><button type="submit">เข้าสู่ศูนย์บัญชาการ GM</button></form></body></html>`;
}

function sendRateLimited(req, res, retryAfterSec, clientIp, label, isAdminRoute = false) {
  recordSecurityAlert("rate_limit", clientIp, `Rate limit exceeded on ${label}`);
  jsonResponse(req, res, 429, { ok: false, error: `ส่งคำขอถี่เกินไป กรุณารออีก ${retryAfterSec} วินาที` }, { "Retry-After": String(retryAfterSec), "Cache-Control": "no-store" }, isAdminRoute);
}

function executeGmAction({ action, body, clientIp, actorLabel, allowAdminOnly }) {
  const act = String(action || "").trim();
  if (!allowAdminOnly && ADMIN_ONLY_GM_ACTIONS.has(act)) {
    return { status: 403, payload: { ok: false, error: "คำสั่งนี้ใช้ได้เฉพาะหน้าเว็บ /admin เท่านั้น" } };
  }
  const db = readAccountsDb();
  const st = readServerState();
  const tag = actorLabel ? `[${actorLabel}] ` : "";

  const findAccount = () => {
    const dbKeyInput = String(body.account_key || "").trim().toLowerCase();
    const uname = String(body.username || "").trim().toLowerCase();
    let resolvedKey = db.accounts[dbKeyInput] ? dbKeyInput : (db.accounts[uname] ? uname : "");
    if (!resolvedKey && uname) {
      const found = Object.entries(db.accounts).find(([, a]) => String(a && a.username || "").toLowerCase() === uname);
      if (found) resolvedKey = found[0];
    }
    return { resolvedKey, acc: resolvedKey ? db.accounts[resolvedKey] : null };
  };

  if (act === "broadcast") {
    const msg = String(body.message || "").trim().slice(0, 220);
    const level = ["gold", "event", "urgent"].includes(String(body.level)) ? String(body.level) : "gold";
    if (!msg) return { status: 400, payload: { ok: false, error: "กรุณากรอกข้อความประกาศ" } };
    st.broadcasts.push({ id: crypto.randomBytes(6).toString("hex"), level, message: msg, created_at: new Date().toISOString() });
    st.broadcasts = st.broadcasts.slice(-20);
    writeServerState(st);
    recordGmAudit("broadcast", "ALL", `${tag}[${level}] ${msg}`);
    return { status: 200, payload: { ok: true, message: "ส่งประกาศเข้าเซิร์ฟเวอร์เรียบร้อยแล้ว!" } };
  }

  if (act === "clear_broadcasts") {
    st.broadcasts = [];
    writeServerState(st);
    recordGmAudit("clear_broadcasts", "ALL", `${tag}Cleared broadcast history`);
    return { status: 200, payload: { ok: true, message: "ล้างประวัติประกาศแล้ว" } };
  }

  if (act === "update_server_settings") {
    if (body.maintenance !== undefined) st.maintenance = Boolean(body.maintenance);
    if (body.maintenance_message !== undefined) st.maintenance_message = String(body.maintenance_message).slice(0, 200);
    if (body.require_approval !== undefined) st.require_approval = Boolean(body.require_approval);
    if (body.motd !== undefined) st.motd = String(body.motd).slice(0, 200);
    if (body.event_name !== undefined) st.event_name = String(body.event_name).slice(0, 80);
    if (body.exp_rate !== undefined && Number.isFinite(Number(body.exp_rate))) st.exp_rate = Math.min(10, Math.max(0.5, Number(body.exp_rate)));
    if (body.drop_rate !== undefined && Number.isFinite(Number(body.drop_rate))) st.drop_rate = Math.min(10, Math.max(0.5, Number(body.drop_rate)));
    writeServerState(st);
    recordGmAudit("update_server_settings", "SERVER", `${tag}maint=${st.maintenance} exp=${st.exp_rate} drop=${st.drop_rate} approval=${st.require_approval}`);
    return { status: 200, payload: { ok: true, message: "บันทึกการตั้งค่าเซิร์ฟเวอร์เรียบร้อย!" } };
  }

  if (act === "send_mail") {
    const target = String(body.target || "").trim();
    const title = String(body.title || "ของขวัญจาก GM").trim().slice(0, 60);
    const message = String(body.message || "").trim().slice(0, 200);
    const gold = Math.min(100000000, Math.max(0, Math.trunc(Number(body.gold || 0))));
    const diamonds = Math.min(1000000, Math.max(0, Math.trunc(Number(body.diamonds || 0))));
    const exp = Math.min(10000000, Math.max(0, Math.trunc(Number(body.exp || 0))));
    const vip_days = Math.min(365, Math.max(0, Math.trunc(Number(body.vip_days || 0))));
    const item_id = String(body.item_id || "").trim();
    const item_qty = Math.min(99, Math.max(1, Math.trunc(Number(body.item_qty || 1))));
    if (item_id && !VALID_ITEM_IDS.has(item_id)) {
      return { status: 400, payload: { ok: false, error: "รหัสไอเทมไม่อยู่ในแคตตาล็อก" } };
    }
    const items = item_id ? [{ item_id, qty: item_qty }] : [];
    let recipients = [];
    if (target === "__ALL__") {
      recipients = Object.values(db.accounts);
    } else {
      const acc = db.accounts[target.toLowerCase()];
      if (!acc) return { status: 404, payload: { ok: false, error: "ไม่พบบัญชีผู้รับ" } };
      recipients = [acc];
    }
    for (const rAcc of recipients) {
      if (!Array.isArray(rAcc.mailbox)) rAcc.mailbox = [];
      rAcc.mailbox.push({
        id: crypto.randomBytes(8).toString("hex"),
        title,
        message,
        gold,
        diamonds,
        exp,
        vip_days,
        items,
        created_at: new Date().toISOString(),
        claimed: false,
      });
    }
    writeAccountsDb(db);
    recordGmAudit("send_mail", target, `${tag}${title} (gold=${gold}, diamonds=${diamonds}, exp=${exp}, vip=${vip_days}, item=${item_id}x${item_qty})`);
    return { status: 200, payload: { ok: true, message: `ส่งจดหมาย GM ถึง ${recipients.length} บัญชีสำเร็จ!` } };
  }

  if (act === "create_gift_code") {
    const code = String(body.code || "").trim().toUpperCase();
    if (!GIFT_CODE_RE.test(code)) return { status: 400, payload: { ok: false, error: "โค้ดต้องเป็น A-Z, 0-9 หรือ _ ยาว 3–24 ตัว" } };
    const item_id = String(body.item_id || "").trim();
    if (item_id && !VALID_ITEM_IDS.has(item_id)) return { status: 400, payload: { ok: false, error: "ไอเทมไม่ถูกต้อง" } };
    st.gift_codes[code] = {
      code,
      max_uses: Math.min(100000, Math.max(1, Math.trunc(Number(body.max_uses || 100)))),
      used_count: 0,
      redeemed_by: [],
      gold: Math.min(10000000, Math.max(0, Math.trunc(Number(body.gold || 0)))),
      diamonds: Math.min(100000, Math.max(0, Math.trunc(Number(body.diamonds || 0)))),
      vip_days: Math.min(365, Math.max(0, Math.trunc(Number(body.vip_days || 0)))),
      item_id,
      item_qty: Math.min(99, Math.max(1, Math.trunc(Number(body.item_qty || 1)))),
      active: true,
      created_at: new Date().toISOString(),
    };
    writeServerState(st);
    recordGmAudit("create_gift_code", code, `${tag}max=${st.gift_codes[code].max_uses}`);
    return { status: 200, payload: { ok: true, message: `สร้างโค้ด ${code} สำเร็จ!` } };
  }

  if (act === "toggle_gift_code") {
    const code = String(body.code || "").trim().toUpperCase();
    if (!st.gift_codes[code]) return { status: 404, payload: { ok: false, error: "ไม่พบโค้ด" } };
    st.gift_codes[code].active = !st.gift_codes[code].active;
    writeServerState(st);
    recordGmAudit("toggle_gift_code", code, `${tag}active=${st.gift_codes[code].active}`);
    return { status: 200, payload: { ok: true, message: `อัปเดตสถานะโค้ด ${code} แล้ว` } };
  }

  if (act === "delete_gift_code") {
    const code = String(body.code || "").trim().toUpperCase();
    delete st.gift_codes[code];
    writeServerState(st);
    recordGmAudit("delete_gift_code", code, `${tag}Deleted`);
    return { status: 200, payload: { ok: true, message: `ลบโค้ด ${code} แล้ว` } };
  }

  if (act === "send_gm_chat") {
    const message = String(body.message || "").trim().slice(0, 180);
    if (!message) return { status: 400, payload: { ok: false, error: "ข้อความว่าง" } };
    st.chat_log.unshift({ id: crypto.randomBytes(6).toString("hex"), channel: "gm", sender: "[GM]", message, created_at: new Date().toISOString() });
    st.chat_log = st.chat_log.slice(0, 100);
    writeServerState(st);
    for (const acc of Object.values(db.accounts)) {
      if (!Array.isArray(acc.pending_commands)) acc.pending_commands = [];
      acc.pending_commands.push({ id: crypto.randomBytes(6).toString("hex"), type: "gm_chat", payload: { message }, created_at: new Date().toISOString() });
      acc.pending_commands = acc.pending_commands.slice(-20);
    }
    writeAccountsDb(db);
    recordGmAudit("send_gm_chat", "ALL", `${tag}${message}`);
    return { status: 200, payload: { ok: true, message: "ส่งข้อความ [GM] เข้าแชทโลกแล้ว!" } };
  }

  if (act === "block_ip") {
    const ip = String(body.ip || "").trim().slice(0, 64);
    if (!ip || ip === clientIp) return { status: 400, payload: { ok: false, error: "IP ไม่ถูกต้องหรือไม่สามารถบล็อก IP ตัวเองได้" } };
    if (!st.ip_blacklist.includes(ip)) st.ip_blacklist.push(ip);
    writeServerState(st);
    recordGmAudit("block_ip", ip, `${tag}Added to IP blacklist`);
    return { status: 200, payload: { ok: true, message: `บล็อก IP ${ip} เรียบร้อย` } };
  }

  if (act === "unblock_ip") {
    const ip = String(body.ip || "").trim();
    st.ip_blacklist = st.ip_blacklist.filter((x) => x !== ip);
    writeServerState(st);
    recordGmAudit("unblock_ip", ip, `${tag}Removed from IP blacklist`);
    return { status: 200, payload: { ok: true, message: `ปลดบล็อก IP ${ip} แล้ว` } };
  }

  const { resolvedKey, acc } = findAccount();
  if (!acc) return { status: 404, payload: { ok: false, error: "ไม่พบผู้ใช้" } };

  if (act === "approve" || act === "unban") {
    acc.status = "active";
    acc.ban_reason = "";
    acc.ban_until = 0;
    recordGmAudit(act, acc.username, `${tag}Account activated`);
  } else if (act === "ban") {
    const reason = String(body.reason || "ละเมิดกฎเซิร์ฟเวอร์").trim().slice(0, 120);
    const hrs = Math.max(0, Number(body.duration_hours || 0));
    acc.status = "banned";
    acc.ban_reason = reason;
    acc.ban_until = hrs > 0 ? Date.now() + hrs * 3600_000 : 0;
    acc.token_version = Number(acc.token_version || 1) + 1;
    recordGmAudit("ban", acc.username, `${tag}${reason} (${hrs > 0 ? hrs + "h" : "ถาวร"})`);
  } else if (act === "mute") {
    const mins = Math.max(1, Math.trunc(Number(body.duration_minutes || 30)));
    acc.mute_until = Date.now() + mins * 60_000;
    recordGmAudit("mute", acc.username, `${tag}${mins} minutes`);
  } else if (act === "unmute") {
    acc.mute_until = 0;
    recordGmAudit("unmute", acc.username, `${tag}Chat unmuted`);
  } else if (act === "set_role") {
    acc.role = body.role === "gm" ? "gm" : "player";
    recordGmAudit("set_role", acc.username, `${tag}role=${acc.role}`);
  } else if (act === "revoke_sessions") {
    acc.token_version = Number(acc.token_version || 1) + 1;
    recordGmAudit("revoke_sessions", acc.username, `${tag}Session kicked`);
  } else if (act === "reset_password") {
    const npw = String(body.new_password || "");
    if (npw.length < 4 || npw.length > 64) return { status: 400, payload: { ok: false, error: "รหัสผ่านใหม่ต้องยาว 4–64 ตัวอักษร" } };
    acc.password_hash = hashPassword(npw);
    acc.token_version = Number(acc.token_version || 1) + 1;
    recordGmAudit("reset_password", acc.username, `${tag}Password reset by GM`);
  } else if (act === "edit_character") {
    const slotIdx = Number(body.slot_index);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx > 2) return { status: 400, payload: { ok: false, error: "ช่องตัวละครไม่ถูกต้อง" } };
    const chars = Array.isArray(acc.characters) ? acc.characters : [];
    const slot = chars.find((c) => Number(c.slot_index) === slotIdx);
    if (!slot) return { status: 404, payload: { ok: false, error: "ไม่พบตัวละครในช่องนี้" } };
    const newName = String(body.display_name || slot.display_name).replace(/[\x00-\x1f\x7f<>]/g, "").trim().slice(0, 20);
    const newCls = ALLOWED_HERO_CLASSES.has(String(body.hero_class || "").toLowerCase()) ? String(body.hero_class).toLowerCase() : slot.hero_class;
    const newLevel = Math.min(60, Math.max(1, Math.trunc(Number(body.level || slot.level || 1))));
    const newGold = Math.min(999999999, Math.max(0, Math.trunc(Number(body.gold ?? slot.gold ?? 500))));
    const newDiamonds = Math.min(99999999, Math.max(0, Math.trunc(Number(body.diamonds ?? 0))));
    if (newName.length >= 2) slot.display_name = newName;
    slot.hero_class = newCls;
    slot.level = newLevel;
    slot.gold = newGold;
    slot.updated_at = new Date().toISOString();
    if (!Array.isArray(acc.pending_commands)) acc.pending_commands = [];
    acc.pending_commands.push({
      id: crypto.randomBytes(6).toString("hex"),
      type: "apply_gm_edit",
      payload: { slot_index: slotIdx, display_name: slot.display_name, hero_class: newCls, level: newLevel, gold: newGold, diamonds: newDiamonds },
      created_at: new Date().toISOString(),
    });
    recordGmAudit("edit_character", `${acc.username}#slot${slotIdx}`, `${tag}name=${slot.display_name} lv=${newLevel} gold=${newGold} dia=${newDiamonds}`);
  } else if (act === "teleport_player") {
    const z = ZONE_MAP.get(String(body.zone_id || ""));
    if (!z) return { status: 400, payload: { ok: false, error: "ไม่พบจุดวาร์ป" } };
    if (!Array.isArray(acc.pending_commands)) acc.pending_commands = [];
    acc.pending_commands.push({
      id: crypto.randomBytes(6).toString("hex"),
      type: "teleport",
      payload: { zone_id: z.id, zone_name: z.name, x: z.x, y: z.y, z: z.z },
      created_at: new Date().toISOString(),
    });
    recordGmAudit("teleport_player", acc.username, `${tag}${z.name} (${z.x}, ${z.z})`);
  } else if (act === "delete") {
    delete db.accounts[resolvedKey];
    writeAccountsDb(db);
    recordGmAudit("delete_account", acc.username, `${tag}Account permanently deleted`);
    return { status: 200, payload: { ok: true, message: `ลบบัญชี ${acc.username} สำเร็จ` } };
  } else {
    return { status: 400, payload: { ok: false, error: "คำสั่งไม่ถูกต้อง" } };
  }

  writeAccountsDb(db);
  return { status: 200, payload: { ok: true, message: `อัปเดตบัญชี ${acc.username} (${act}) สำเร็จ` } };
}

const server = http.createServer(async (req, res) => {
  const fullUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const urlPath = fullUrl.pathname;
  const isAdminRoute = urlPath === "/admin" || urlPath.startsWith("/admin/") || urlPath.startsWith("/api/admin/");
  const clientIp = getClientIp(req);

  if (req.method === "OPTIONS") {
    res.writeHead(204, { ...securityHeaders(false), ...getCorsHeaders(req, isAdminRoute) });
    res.end();
    return;
  }

  if (!isAdminRoute) {
    const srvState = readServerState();
    if (Array.isArray(srvState.ip_blacklist) && srvState.ip_blacklist.includes(clientIp)) {
      jsonResponse(req, res, 403, { ok: false, error: "IP ของคุณถูกระงับการใช้งานโดยผู้ดูแลระบบ" }, { "Cache-Control": "no-store" });
      return;
    }
  }

  if ((urlPath === "/healthz" || urlPath === "/health" || urlPath === "/api/health") && req.method === "GET") {
    jsonResponse(req, res, 200, {
      ok: true,
      db: Boolean(store.isDbReady?.()),
      dbConfigured: Boolean(DATABASE_URL),
      oauthConfigured: Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
      emailConfigured: Boolean(EMAIL_PROVIDER_KEY),
      paymentWebhookConfigured: Boolean(PAYMENT_WEBHOOK_SECRET),
      godotReady,
      wsPort: GODOT_WS_PORT,
      activeWsConnections: activeSockets,
      webDirExists: fs.existsSync(path.join(WEB_DIR, "index.html")),
    });
    return;
  }

  if (urlPath === "/privacy" && req.method === "GET") { htmlResponse(res, 200, renderLegalHtml("privacy")); return; }
  if (urlPath === "/terms" && req.method === "GET") { htmlResponse(res, 200, renderLegalHtml("terms")); return; }

  if (urlPath === "/api/auth/config" && req.method === "GET") {
    const st = readServerState();
    jsonResponse(req, res, 200, {
      ok: true,
      googleEnabled: Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
      googleClientId: GOOGLE_CLIENT_ID,
      requireApproval: st.require_approval,
      maintenance: st.maintenance,
      maintenanceMessage: st.maintenance_message,
      motd: st.motd,
      rates: { exp_rate: st.exp_rate, drop_rate: st.drop_rate, event_name: st.event_name },
    }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/auth/me" && req.method === "GET") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db, "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่");
    if (!bearer) return;
    const st = readServerState();
    if (st.maintenance && (bearer.acc.role || "player") !== "gm") {
      jsonResponse(req, res, 503, { ok: false, error: st.maintenance_message }, { "Cache-Control": "no-store" });
      return;
    }
    jsonResponse(req, res, 200, {
      ok: true,
      account: {
        id: bearer.acc.id,
        username: bearer.acc.username,
        email: bearer.acc.email || "",
        email_verified: Boolean(bearer.acc.email_verified),
        otp_deadline_at: Number(bearer.acc.otp_deadline_at || 0),
        status: bearer.acc.status || "active",
        role: bearer.acc.role || "player",
        auth_provider: bearer.acc.auth_provider || "password",
      },
      characters: Array.isArray(bearer.acc.characters) ? bearer.acc.characters : [],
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
      htmlResponse(res, 400, renderGoogleResultHtml(false, "คำขอไม่ถูกต้อง", "รหัส state สำหรับเชื่อมต่อ Google ไม่ถูกต้อง"));
      return;
    }
    prunePendingGoogleAuth();
    if (pendingGoogleAuth.has(state)) {
      htmlResponse(res, 409, renderGoogleResultHtml(false, "รหัสเชื่อมต่อซ้ำ", "กรุณากลับไปกดปุ่มเข้าสู่ระบบ Google ในเกมใหม่อีกครั้ง"));
      return;
    }
    if (pendingGoogleAuth.size >= PENDING_GOOGLE_MAX) {
      htmlResponse(res, 503, renderGoogleResultHtml(false, "เซิร์ฟเวอร์มีคำขอหนาแน่น", "กรุณารอสักครู่แล้วลองใหม่"));
      return;
    }
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      pendingGoogleAuth.set(state, { pending: false, ok: false, error: "ยังไม่ได้ตั้งค่า Google OAuth", expiresAt: Date.now() + 120_000 });
      htmlResponse(res, 501, renderGoogleResultHtml(false, "ยังไม่เปิดใช้งาน Google Login", "กรุณาสมัครด้วยไอดีและรหัสผ่านในเกมก่อนครับ"));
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
    res.writeHead(302, { Location: authUrl.toString(), "Cache-Control": "no-store", ...securityHeaders(false) });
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
      if (validState) pendingGoogleAuth.set(state, { pending: false, ok: false, error: msg, expiresAt: Date.now() + 120_000 });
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
          if (payload.aud !== GOOGLE_CLIENT_ID || !GOOGLE_ISSUERS.has(String(payload.iss || ""))) payload = null;
        }
      } else if (tokenData.access_token) {
        const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
          headers: { Authorization: `Bearer ${String(tokenData.access_token)}` },
        });
        if (userRes.ok) payload = await userRes.json();
      }
      if (!payload || !payload.sub) {
        const msg = "ตรวจสอบข้อมูลบัญชี Google ไม่สำเร็จ";
        pendingGoogleAuth.set(state, { pending: false, ok: false, error: msg, expiresAt: Date.now() + 120_000 });
        htmlResponse(res, 401, renderGoogleResultHtml(false, "ยืนยันตัวตนไม่สำเร็จ", msg));
        return;
      }
      const result = upsertGoogleAccount(payload, clientIp);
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
      htmlResponse(res, 200, renderGoogleResultHtml(true, "เข้าสู่ระบบด้วย Google สำเร็จ!", `ยินดีต้อนรับ ${result.account.username} — กลับไปที่หน้าต่างเกมได้เลย`));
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
    jsonResponse(req, res, 200, { ok: true, godotReady, servers: buildServersSnapshot() });
    return;
  }

  if (urlPath === "/api/auth/register" && req.method === "POST") {
    const rl = checkRateLimit(`auth_register:${clientIp}`, 10, 60 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "register"); return; }
    const st = readServerState();
    if (st.maintenance) {
      jsonResponse(req, res, 503, { ok: false, error: st.maintenance_message }, { "Cache-Control": "no-store" });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const rawUser = String(body.username || "").trim();
      const password = String(body.password || "");
      const email = String(body.email || "").trim().toLowerCase();
      const recoveryHint = String(body.recovery_hint || email || "").trim().toLowerCase();
      if (!/^[a-zA-Z0-9_]{3,16}$/.test(rawUser)) {
        jsonResponse(req, res, 400, { ok: false, error: "ชื่อผู้ใช้ต้องเป็น a-z, A-Z, 0-9 หรือ _ ยาว 3–16 ตัวอักษร" }, { "Cache-Control": "no-store" });
        return;
      }
      if (password.length < 4 || password.length > 64) {
        jsonResponse(req, res, 400, { ok: false, error: "รหัสผ่านต้องยาว 4–64 ตัวอักษร" }, { "Cache-Control": "no-store" });
        return;
      }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        jsonResponse(req, res, 400, { ok: false, error: "รูปแบบอีเมลไม่ถูกต้อง" }, { "Cache-Control": "no-store" });
        return;
      }
      const db = readAccountsDb();
      const key = rawUser.toLowerCase();
      if (db.accounts[key]) {
        jsonResponse(req, res, 409, { ok: false, error: "ชื่อบัญชีนี้มีผู้ใช้งานแล้ว" }, { "Cache-Control": "no-store" });
        return;
      }
      const accountId = crypto.randomUUID();
      const isUserGm = /^usergm/i.test(rawUser);
      const initialStatus = (st.require_approval || isUserGm) ? "pending" : "active";
      const otpCode = String(crypto.randomInt(100000, 1000000));
      const sid = crypto.randomBytes(8).toString("hex");
      const nowMs = Date.now();
      db.accounts[key] = {
        id: accountId,
        username: rawUser,
        email,
        email_verified: false,
        otp_code_hash: hashOtpCode(otpCode),
        otp_expires_at: nowMs + 15 * 60_000,
        otp_deadline_at: nowMs + 3 * 24 * 60 * 60 * 1000,
        password_hash: hashPassword(password),
        recovery_hint: recoveryHint,
        auth_provider: "password",
        role: "player",
        status: initialStatus,
        token_version: 1,
        active_session_id: initialStatus === "active" ? sid : "",
        last_ip: clientIp,
        created_at: new Date().toISOString(),
        characters: [],
        mailbox: [],
        pending_commands: [],
      };
      writeAccountsDb(db);
      recordGmAudit("register_password", rawUser, `email=${email || "-"} status=${initialStatus} ip=${clientIp}`);
      if (initialStatus === "pending") {
        jsonResponse(req, res, 201, {
          ok: true,
          pending: true,
          requires_gm_approval: isUserGm,
          message: isUserGm
            ? "บัญชี usergm ต้องรอแอดมินอนุมัติที่หน้า /admin ก่อนเข้าเล่น"
            : "สมัครสมาชิกสำเร็จ กรุณารอแอดมินอนุมัติบัญชีที่หน้า /admin ก่อนเข้าเล่น",
          account: { id: accountId, username: rawUser, status: "pending", email, email_verified: false },
        }, { "Cache-Control": "no-store" });
        return;
      }
      const token = signToken({ sub: key, id: accountId, tv: 1, sid, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
      jsonResponse(req, res, 201, {
        ok: true,
        pending: false,
        token,
        otp_sent: Boolean(email),
        ...(EXPOSE_DEV_OTP ? { dev_otp: otpCode } : {}),
        account: {
          id: accountId,
          username: rawUser,
          email,
          email_verified: false,
          otp_deadline_at: db.accounts[key].otp_deadline_at,
          status: "active",
          role: "player",
          auth_provider: "password",
          created_at: db.accounts[key].created_at,
        },
        characters: [],
      }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auth/verify-otp" && req.method === "POST") {
    const rl = checkRateLimit(`auth_otp:${clientIp}`, 15, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "verify-otp"); return; }
    try {
      const body = await readJsonBody(req);
      const code = String(body.code || body.otp || "").trim();
      const db = readAccountsDb();
      let acc = null;
      const bearer = getBearerAccount(req, db);
      if (bearer && !bearer.sessionReplaced) {
        acc = bearer.acc;
      } else {
        const key = String(body.username || "").trim().toLowerCase();
        acc = key ? db.accounts[key] : null;
      }
      if (!acc) {
        jsonResponse(req, res, 404, { ok: false, error: "ไม่พบบัญชีผู้ใช้" }, { "Cache-Control": "no-store" });
        return;
      }
      if (!code || acc.otp_code_hash !== hashOtpCode(code)) {
        jsonResponse(req, res, 400, { ok: false, error: "รหัส OTP ไม่ถูกต้อง" }, { "Cache-Control": "no-store" });
        return;
      }
      if (Date.now() > Number(acc.otp_expires_at || 0)) {
        jsonResponse(req, res, 400, { ok: false, error: "รหัส OTP หมดอายุแล้ว กรุณาขอรหัสใหม่" }, { "Cache-Control": "no-store" });
        return;
      }
      acc.email_verified = true;
      acc.otp_code_hash = "";
      acc.otp_expires_at = 0;
      writeAccountsDb(db);
      recordGmAudit("verify_email_otp", acc.username, `Email verified (${acc.email || "-"})`);
      jsonResponse(req, res, 200, { ok: true, email_verified: true, message: "ยืนยันอีเมลสำเร็จแล้ว" }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auth/resend-otp" && req.method === "POST") {
    const rl = checkRateLimit(`auth_resend_otp:${clientIp}`, 5, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "resend-otp"); return; }
    try {
      const body = await readJsonBody(req);
      const db = readAccountsDb();
      let acc = null;
      const bearer = getBearerAccount(req, db);
      if (bearer && !bearer.sessionReplaced) acc = bearer.acc;
      else if (body.username) acc = db.accounts[String(body.username).trim().toLowerCase()];
      if (!acc) {
        jsonResponse(req, res, 404, { ok: false, error: "ไม่พบบัญชีผู้ใช้" }, { "Cache-Control": "no-store" });
        return;
      }
      if (body.email) {
        const em = String(body.email).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
          jsonResponse(req, res, 400, { ok: false, error: "รูปแบบอีเมลไม่ถูกต้อง" }, { "Cache-Control": "no-store" });
          return;
        }
        acc.email = em;
      }
      const otpCode = String(crypto.randomInt(100000, 1000000));
      acc.otp_code_hash = hashOtpCode(otpCode);
      acc.otp_expires_at = Date.now() + 15 * 60_000;
      writeAccountsDb(db);
      jsonResponse(req, res, 200, {
        ok: true,
        otp_sent: true,
        ...(EXPOSE_DEV_OTP ? { dev_otp: otpCode } : {}),
      }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auth/login" && req.method === "POST") {
    const rl = checkRateLimit(`auth_login:${clientIp}`, 20, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "login"); return; }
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
      checkAutoUnban(acc, db);
      const st = readServerState();
      if (st.maintenance && (acc.role || "player") !== "gm") {
        jsonResponse(req, res, 503, { ok: false, error: st.maintenance_message }, { "Cache-Control": "no-store" });
        return;
      }
      if (acc.status === "pending") {
        jsonResponse(req, res, 403, { ok: false, error: "บัญชีนี้อยู่ระหว่างรอแอดมินกดอนุมัติ (/admin)" }, { "Cache-Control": "no-store" });
        return;
      }
      if (acc.status === "banned") {
        recordSecurityAlert("banned_login", clientIp, `Banned account login attempt: ${acc.username}`);
        jsonResponse(req, res, 403, { ok: false, error: `บัญชีนี้ถูกระงับการใช้งาน${acc.ban_reason ? " (" + acc.ban_reason + ")" : ""}` }, { "Cache-Control": "no-store" });
        return;
      }
      if (acc.auth_provider === "password" && !acc.email_verified && acc.otp_deadline_at && Date.now() > Number(acc.otp_deadline_at)) {
        jsonResponse(req, res, 403, {
          ok: false,
          require_email_verification: true,
          error: "ครบกำหนด 3 วันแล้ว กรุณายืนยันอีเมลด้วยรหัส OTP ก่อนเข้าสู่ระบบต่อ",
        }, { "Cache-Control": "no-store" });
        return;
      }
      const sid = crypto.randomBytes(8).toString("hex");
      acc.active_session_id = sid;
      acc.last_ip = clientIp;
      writeAccountsDb(db);
      const token = signToken({
        sub: key,
        id: acc.id,
        tv: Number(acc.token_version || 1),
        sid,
        exp: Date.now() + 1000 * 60 * 60 * 24 * 30,
      });
      jsonResponse(req, res, 200, {
        ok: true,
        token,
        account: {
          id: acc.id,
          username: acc.username,
          email: acc.email || "",
          email_verified: Boolean(acc.email_verified),
          otp_deadline_at: Number(acc.otp_deadline_at || 0),
          status: acc.status || "active",
          role: acc.role || "player",
          auth_provider: acc.auth_provider || "password",
          created_at: acc.created_at,
        },
        characters: Array.isArray(acc.characters) ? acc.characters : [],
      }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auth/reset-password" && req.method === "POST") {
    const rl = checkRateLimit(`auth_reset:${clientIp}`, 5, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "reset-password"); return; }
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
      const result = upsertGoogleAccount(payload, clientIp);
      if (!result.ok) {
        jsonResponse(req, res, result.status || 403, { ok: false, error: result.error }, { "Cache-Control": "no-store" });
        return;
      }
      jsonResponse(req, res, 200, { ok: true, token: result.token, account: result.account, characters: result.characters }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  // PLAYER LIVE SYNC / GM MAIL / COMMANDS / CHAT / REDEEM
  if (urlPath === "/api/player/sync" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db, "บัญชีถูกออกจากระบบหรือหมดอายุ");
    if (!bearer) return;
    const { acc } = bearer;
    const st = readServerState();
    if (st.maintenance && (acc.role || "player") !== "gm") {
      jsonResponse(req, res, 503, { ok: false, maintenance: true, error: st.maintenance_message }, { "Cache-Control": "no-store" });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const authState = await store.getCharacterState({
        accountKey: bearer.key,
        serverId,
        charId,
        defaults: {
          name: String(body.character_name || acc.username || "ผู้กล้า").slice(0, 24),
          classId: ALLOWED_HERO_CLASSES.has(String(body.hero_class || "").toLowerCase()) ? String(body.hero_class).toLowerCase() : "muaythai",
          level: Math.min(60, Math.max(1, Math.trunc(Number(body.level || 1)))),
        },
      });
      acc.last_seen_at = new Date().toISOString();
      acc.last_ip = clientIp;
      const liveLevel = Math.min(60, Math.max(1, Math.trunc(Number(body.level || authState.character.level || 1))));
      // Authoritative ledger values replace client-supplied gold/diamonds
      const authGold = Math.max(0, Math.trunc(Number(authState.character.gold || 0)));
      const authDiamonds = Math.max(0, Math.trunc(Number(authState.entitlement.diamonds || 0)));
      acc.live_state = {
        character_name: String(body.character_name || "").replace(/[\x00-\x1f\x7f<>]/g, "").slice(0, 24),
        hero_class: ALLOWED_HERO_CLASSES.has(String(body.hero_class || "").toLowerCase()) ? String(body.hero_class).toLowerCase() : "muaythai",
        level: liveLevel,
        gold: authGold,
        diamonds: authDiamonds,
        zone: String(body.zone || "village").slice(0, 40),
        x: Number.isFinite(Number(body.x)) ? Number(body.x) : 0,
        z: Number.isFinite(Number(body.z)) ? Number(body.z) : 0,
      };
      writeAccountsDb(db);

      const lastBcId = String(body.last_broadcast_id || "").trim();
      let newBroadcasts = st.broadcasts;
      if (lastBcId) {
        const idx = st.broadcasts.findIndex((b) => b.id === lastBcId);
        newBroadcasts = idx >= 0 ? st.broadcasts.slice(idx + 1) : st.broadcasts.slice(-3);
      } else {
        newBroadcasts = st.broadcasts.slice(-1);
      }

      const pendingMail = (Array.isArray(acc.mailbox) ? acc.mailbox : []).filter((m) => !m.claimed);
      const pendingCommands = Array.isArray(acc.pending_commands) ? acc.pending_commands : [];
      jsonResponse(req, res, 200, {
        ok: true,
        role: acc.role || "player",
        muted_until: Number(acc.mute_until || 0),
        maintenance: false,
        motd: st.motd,
        gold: authGold,
        diamonds: authDiamonds,
        isVip: authState.isVip,
        rates: { exp_rate: st.exp_rate, drop_rate: st.drop_rate, event_name: st.event_name },
        broadcasts: newBroadcasts,
        pending_mail: pendingMail,
        pending_commands: pendingCommands,
      }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/player/mail/claim" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const mailId = String(body.mail_id || "").trim();
      const mailbox = Array.isArray(bearer.acc.mailbox) ? bearer.acc.mailbox : [];
      const found = mailbox.find((m) => m.id === mailId && !m.claimed);
      if (!found) { jsonResponse(req, res, 404, { ok: false, error: "ไม่พบจดหมายหรือรับไปแล้ว" }, { "Cache-Control": "no-store" }); return; }
      found.claimed = true;
      found.claimed_at = new Date().toISOString();
      writeAccountsDb(db);
      jsonResponse(req, res, 200, { ok: true, mail: found }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/player/command/ack" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const cmdId = String(body.command_id || "").trim();
      bearer.acc.pending_commands = (Array.isArray(bearer.acc.pending_commands) ? bearer.acc.pending_commands : []).filter((c) => c.id !== cmdId);
      writeAccountsDb(db);
      jsonResponse(req, res, 200, { ok: true }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/player/chat" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    if (Number(bearer.acc.mute_until || 0) > Date.now()) {
      jsonResponse(req, res, 403, { ok: false, error: "บัญชีของคุณถูก GM ปิดแชทชั่วคราว" }, { "Cache-Control": "no-store" });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const txt = String(body.message || "").replace(/[\x00-\x1f\x7f<>]/g, "").trim().slice(0, 160);
      if (!txt) { jsonResponse(req, res, 400, { ok: false, error: "ข้อความว่าง" }); return; }
      const st = readServerState();
      st.chat_log.unshift({
        id: crypto.randomBytes(6).toString("hex"),
        channel: String(body.channel || "world").slice(0, 16),
        sender: String((bearer.acc.live_state && bearer.acc.live_state.character_name) || bearer.acc.username),
        message: txt,
        created_at: new Date().toISOString(),
      });
      st.chat_log = st.chat_log.slice(0, 100);
      writeServerState(st);
      jsonResponse(req, res, 200, { ok: true }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (urlPath === "/api/redeem" && req.method === "POST") {
    const rl = checkRateLimit(`redeem:${clientIp}`, 10, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "redeem"); return; }
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db, "กรุณาเข้าสู่ระบบบัญชีออนไลน์ก่อนใช้โค้ด");
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const code = String(body.code || "").trim().toUpperCase();
      if (!GIFT_CODE_RE.test(code)) {
        jsonResponse(req, res, 400, { ok: false, error: "รูปแบบโค้ดไม่ถูกต้อง" }, { "Cache-Control": "no-store" });
        return;
      }
      const st = readServerState();
      const gift = st.gift_codes[code];
      if (!gift || !gift.active) {
        jsonResponse(req, res, 404, { ok: false, error: "ไม่พบโค้ดนี้หรือโค้ดถูกปิดใช้งานแล้ว" }, { "Cache-Control": "no-store" });
        return;
      }
      if (Number(gift.used_count || 0) >= Number(gift.max_uses || 1)) {
        jsonResponse(req, res, 409, { ok: false, error: "โค้ดนี้ถูกใช้งานครบจำนวนแล้ว" }, { "Cache-Control": "no-store" });
        return;
      }
      const redeemed = Array.isArray(gift.redeemed_by) ? gift.redeemed_by : [];
      if (redeemed.includes(bearer.key)) {
        jsonResponse(req, res, 409, { ok: false, error: "บัญชีนี้ใช้โค้ดนี้ไปแล้ว" }, { "Cache-Control": "no-store" });
        return;
      }
      gift.used_count = Number(gift.used_count || 0) + 1;
      gift.redeemed_by = [...redeemed, bearer.key];
      writeServerState(st);

      const mail = {
        id: crypto.randomBytes(8).toString("hex"),
        title: `โค้ดของขวัญ ${code}`,
        message: `แลกรับรางวัลจากโค้ด ${code} สำเร็จ!`,
        gold: Number(gift.gold || 0),
        diamonds: Number(gift.diamonds || 0),
        exp: 0,
        vip_days: Number(gift.vip_days || 0),
        items: gift.item_id ? [{ item_id: gift.item_id, qty: Number(gift.item_qty || 1) }] : [],
        created_at: new Date().toISOString(),
        claimed: false,
      };
      if (!Array.isArray(bearer.acc.mailbox)) bearer.acc.mailbox = [];
      bearer.acc.mailbox.push(mail);
      writeAccountsDb(db);
      jsonResponse(req, res, 200, { ok: true, mail, message: `ใช้โค้ด ${code} สำเร็จ! กำลังส่งรางวัลเข้าตัวละคร` }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message });
    }
    return;
  }

  // ADMIN AUTH & GM COMMAND CENTER
  if (urlPath === "/admin" && req.method === "GET") {
    if (!ADMIN_KEY) { htmlResponse(res, 503, renderAdminLoginHtml("เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า ADMIN_KEY ใน Render")); return; }
    const adminSession = verifyAdminSession(req);
    if (!adminSession) { htmlResponse(res, 200, renderAdminLoginHtml()); return; }
    htmlResponse(res, 200, renderAdminDashboardHtml(adminSession.csrf, buildAdminSnapshot()));
    return;
  }

  if (urlPath === "/admin/login" && req.method === "POST") {
    if (!ADMIN_KEY) { htmlResponse(res, 503, renderAdminLoginHtml("เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า ADMIN_KEY ใน Render")); return; }
    const rl = checkRateLimit(`admin_login:${clientIp}`, 10, 15 * 60_000);
    if (!rl.allowed) {
      recordSecurityAlert("admin_bruteforce", clientIp, "Admin login rate limit exceeded");
      htmlResponse(res, 429, renderAdminLoginHtml(`ลองเข้าสู่ระบบผิดเกินกำหนด กรุณารอ ${rl.retryAfterSec} วินาที`));
      return;
    }
    try {
      const body = await readFormOrJsonBody(req);
      const keyInput = String(body.key || "").trim();
      if (!safeEqualSecret(keyInput, ADMIN_KEY)) {
        recordSecurityAlert("admin_bad_password", clientIp, "Failed admin login attempt");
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
      recordGmAudit("admin_login", "SYSTEM", `IP ${clientIp}`);
      res.writeHead(303, { Location: "/admin", "Set-Cookie": cookieFlags, "Cache-Control": "no-store", ...securityHeaders(false) });
      res.end();
    } catch (err) {
      htmlResponse(res, 400, renderAdminLoginHtml(err.message));
    }
    return;
  }

  if (urlPath === "/admin/logout" && req.method === "POST") {
    const isHttps = resolveRequestOrigin(req).startsWith("https://");
    const clearFlags = [`${ADMIN_COOKIE_NAME}=`, "HttpOnly", "SameSite=Strict", "Path=/", "Max-Age=0", ...(isHttps ? ["Secure"] : [])].join("; ");
    res.writeHead(303, { Location: "/admin", "Set-Cookie": clearFlags, "Cache-Control": "no-store", ...securityHeaders(false) });
    res.end();
    return;
  }

  if (urlPath === "/api/admin/snapshot" && req.method === "GET") {
    const adminSession = verifyAdminSession(req);
    if (!adminSession) { jsonResponse(req, res, 401, { ok: false, error: "Unauthorized" }, {}, true); return; }
    jsonResponse(req, res, 200, { ok: true, ...buildAdminSnapshot() }, { "Cache-Control": "no-store" }, true);
    return;
  }

  if (urlPath === "/api/admin/backup" && req.method === "GET") {
    const adminSession = verifyAdminSession(req);
    if (!adminSession) { jsonResponse(req, res, 401, { ok: false, error: "Unauthorized" }, {}, true); return; }
    const db = readAccountsDb();
    const safeAccounts = Object.create(null);
    for (const [k, acc] of Object.entries(db.accounts || {})) {
      const clone = { ...acc };
      delete clone.password_hash;
      safeAccounts[k] = clone;
    }
    const bundle = JSON.stringify({
      exportedAt: new Date().toISOString(),
      note: "password_hash fields redacted from export",
      serverState: readServerState(),
      accounts: safeAccounts,
      audit: readGmAudit().entries,
    }, null, 2);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="tlo-backup-${stamp}.json"`,
      "Content-Length": Buffer.byteLength(bundle),
      "Cache-Control": "no-store",
      ...securityHeaders(false),
    });
    res.end(bundle);
    return;
  }

  if (urlPath === "/api/admin/action" && req.method === "POST") {
    const rl = checkRateLimit(`admin_action:${clientIp}`, 120, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "admin-action", true); return; }
    const adminSession = verifyAdminSession(req);
    if (!adminSession) { jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบแอดมินใหม่อีกครั้ง" }, {}, true); return; }
    const csrfHeader = String(req.headers["x-admin-csrf"] || "").trim();
    if (!safeEqualSecret(csrfHeader, adminSession.csrf) || !isSameOriginAdminRequest(req)) {
      jsonResponse(req, res, 403, { ok: false, error: "การยืนยันความปลอดภัย (CSRF/Origin) ไม่ผ่าน" }, {}, true);
      return;
    }
    try {
      const body = await readJsonBody(req);
      const out = executeGmAction({
        action: body.action,
        body,
        clientIp,
        actorLabel: "ADMIN",
        allowAdminOnly: true,
      });
      jsonResponse(req, res, out.status, out.payload, {}, true);
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, {}, true);
    }
    return;
  }

  // IN-GAME GM API (Bearer-authenticated; verify ADMIN_KEY or requires account role === "gm")
  if (urlPath === "/api/gm/verify-key" && req.method === "POST") {
    if (!ADMIN_KEY) {
      jsonResponse(req, res, 503, { ok: false, error: "เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า ADMIN_KEY ใน Render" }, { "Cache-Control": "no-store" });
      return;
    }
    const rl = checkRateLimit(`gm_verify:${clientIp}`, 5, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "gm-verify"); return; }
    const db = readAccountsDb();
    const bearer = getBearerAccount(req, db);
    if (!bearer) {
      jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบบัญชีออนไลน์ก่อนยืนยันสิทธิ์ GM" }, { "Cache-Control": "no-store" });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const keyInput = String(body.key || "").trim();
      if (!safeEqualSecret(keyInput, ADMIN_KEY)) {
        recordSecurityAlert("gm_bad_key", clientIp, `Failed in-game GM key by ${bearer.acc.username}`);
        jsonResponse(req, res, 403, { ok: false, error: "รหัสผ่านแอดมินไม่ถูกต้อง" }, { "Cache-Control": "no-store" });
        return;
      }
      bearer.acc.role = "gm";
      writeAccountsDb(db);
      recordGmAudit("gm_verify_key", bearer.acc.username, `Verified via ADMIN_KEY from IP ${clientIp}`);
      jsonResponse(req, res, 200, { ok: true, role: "gm", message: "ยืนยันสิทธิ์ GM สำเร็จ! เปิดแผงควบคุม GM ได้ทันที" }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/gm/snapshot" && req.method === "GET") {
    const db = readAccountsDb();
    const bearer = getBearerAccount(req, db);
    if (!bearer) {
      jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" }, { "Cache-Control": "no-store" });
      return;
    }
    if ((bearer.acc.role || "player") !== "gm" || (bearer.acc.status || "active") !== "active") {
      jsonResponse(req, res, 403, { ok: false, error: "บัญชีนี้ไม่มีสิทธิ์ GM" }, { "Cache-Control": "no-store" });
      return;
    }
    const snap = buildAdminSnapshot();
    const safeAccounts = (snap.accounts || []).map((a) => ({
      dbKey: a.dbKey,
      username: a.username,
      role: a.role,
      status: a.status,
      ban_reason: a.ban_reason,
      mute_until: a.mute_until,
      online: a.online,
      live_state: a.live_state,
      characters: a.characters,
      pendingMailCount: a.pendingMailCount,
    }));
    const srv = snap.serverState || {};
    jsonResponse(req, res, 200, {
      ok: true,
      stats: snap.stats,
      serverState: {
        maintenance: Boolean(srv.maintenance),
        maintenance_message: srv.maintenance_message || "",
        require_approval: Boolean(srv.require_approval),
        motd: srv.motd || "",
        exp_rate: Number(srv.exp_rate || 1.0),
        drop_rate: Number(srv.drop_rate || 1.0),
        event_name: srv.event_name || "",
        broadcasts: Array.isArray(srv.broadcasts) ? srv.broadcasts : [],
        chat_log: Array.isArray(srv.chat_log) ? srv.chat_log : [],
      },
      accounts: safeAccounts,
      items: GM_ITEM_CATALOG,
      zones: GM_TELEPORT_ZONES,
    }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/gm/action" && req.method === "POST") {
    const rl = checkRateLimit(`gm_action:${clientIp}`, 120, 15 * 60_000);
    if (!rl.allowed) { sendRateLimited(req, res, rl.retryAfterSec, clientIp, "gm-action"); return; }
    const db = readAccountsDb();
    const bearer = getBearerAccount(req, db);
    if (!bearer) {
      jsonResponse(req, res, 401, { ok: false, error: "กรุณาเข้าสู่ระบบใหม่อีกครั้ง" }, { "Cache-Control": "no-store" });
      return;
    }
    if ((bearer.acc.role || "player") !== "gm" || (bearer.acc.status || "active") !== "active") {
      jsonResponse(req, res, 403, { ok: false, error: "บัญชีนี้ไม่มีสิทธิ์ GM" }, { "Cache-Control": "no-store" });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const out = executeGmAction({
        action: body.action,
        body,
        clientIp,
        actorLabel: `GM:${bearer.acc.username}`,
        allowAdminOnly: false,
      });
      jsonResponse(req, res, out.status, out.payload, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  // CHARACTER CLOUD SLOTS & SERVER-AUTHORITATIVE ECONOMY ENDPOINTS
  if (urlPath === "/api/economy/state" && req.method === "GET") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const { serverId, charId } = resolveEconomyIds(bearer, {}, fullUrl.searchParams);
      const data = await store.getCharacterState({ accountKey: bearer.key, serverId, charId });
      jsonResponse(req, res, 200, { ok: true, ...data }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/gather" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.gatherLifeSkill({
        accountKey: bearer.key,
        serverId,
        charId,
        skillId: String(body.skillId || body.skill_id || body.kind || ""),
        isNightTime: Boolean(body.isNightTime ?? body.is_night_time),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/craft" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.craftRecipe({
        accountKey: bearer.key,
        serverId,
        charId,
        recipeId: String(body.recipe_id || body.recipeId || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/enhance" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.enhanceItem({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: String(body.item_uid || body.itemUid || ""),
        useAntiBreak: Boolean(body.use_anti_break ?? body.useAntiBreak),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/polish" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.polishGrade({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: String(body.item_uid || body.itemUid || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/reroll" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const lockIndex = Number.isInteger(Number(body.lock_index ?? body.lockIndex))
        ? Number(body.lock_index ?? body.lockIndex)
        : (Array.isArray(body.locked_indices || body.lockedIndices) && (body.locked_indices || body.lockedIndices).length > 0
            ? Number((body.locked_indices || body.lockedIndices)[0])
            : -1);
      const out = await store.rerollOptions({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: String(body.item_uid || body.itemUid || ""),
        lockIndex,
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/npc-buy" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.npcBuy({
        accountKey: bearer.key,
        serverId,
        charId,
        itemId: String(body.item_id || body.item_key || body.itemKey || ""),
        qty: Number(body.qty || 1),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/npc-sell" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.npcSell({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: body.itemUid ? String(body.itemUid) : body.item_uid ? String(body.item_uid) : "",
        materialId: body.materialId ? String(body.materialId) : body.material_id ? String(body.material_id) : "",
        qty: Number(body.qty || 1),
        sellAllJunk: Boolean(body.sellAllJunk ?? body.sell_all_junk),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/reset-build" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.resetBuild({
        accountKey: bearer.key,
        serverId,
        charId,
        useScroll: Boolean(body.use_scroll ?? body.useScroll),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/revive" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.reviveCharacter({
        accountKey: bearer.key,
        serverId,
        charId,
        mode: String(body.mode || "here"),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/advance-class" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.advanceClass({
        accountKey: bearer.key,
        serverId,
        charId,
        faction: String(body.faction || "order"),
        highClassId: String(body.high_class_id || body.highClassId || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/preset/save" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.savePreset({
        accountKey: bearer.key,
        serverId,
        charId,
        presetName: String(body.preset_name || body.preset_key || body.presetKey || "farm"),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/economy/event/claim" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.claimEvent({
        accountKey: bearer.key,
        serverId,
        charId,
        eventCode: String(body.event_code || body.eventCode || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/market/listings" && req.method === "GET") {
    try {
      const serverId = String(fullUrl.searchParams.get("server_id") || "sukhothai").toLowerCase();
      const listings = await marketplace.searchListings({
        serverId,
        slot: String(fullUrl.searchParams.get("slot") || ""),
        rarity: String(fullUrl.searchParams.get("rarity") || ""),
        minPlus: Number(fullUrl.searchParams.get("min_plus") || 0),
        q: String(fullUrl.searchParams.get("q") || ""),
      });
      jsonResponse(req, res, 200, { ok: true, listings }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/market/list" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await marketplace.listItem({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: String(body.item_uid || body.itemUid || ""),
        priceGold: Number(body.price_gold ?? body.priceGold ?? 0),
        accountMeta: { authProvider: bearer.acc.auth_provider || "password", emailVerified: Boolean(bearer.acc.email_verified) },
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/market/buy" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await marketplace.buyListing({
        accountKey: bearer.key,
        serverId,
        charId,
        listingId: String(body.listing_id || body.listingId || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/market/cancel" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await marketplace.cancelListing({
        accountKey: bearer.key,
        serverId,
        charId,
        listingId: String(body.listing_id || body.listingId || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/trade/create" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    const verified = (bearer.acc.auth_provider || "password") === "google" || Boolean(bearer.acc.email_verified);
    if (!verified) {
      jsonResponse(req, res, 403, { ok: false, error: "กรุณายืนยันบัญชี (Google OAuth หรือ Email OTP) ก่อนแลกเปลี่ยนโดยตรง", code: "verify_required" }, { "Cache-Control": "no-store" });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await directTrade.createTrade({
        serverId,
        initiatorAccountKey: bearer.key,
        initiatorCharId: String(body.initiator_char_id || body.initiatorCharId || charId),
        partnerAccountKey: String(body.partner_account_key || body.partnerAccountKey || "").toLowerCase(),
        partnerCharId: String(body.partner_char_id || body.partnerCharId || ""),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/trade/offer" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const out = await directTrade.setOffer({
        accountKey: bearer.key,
        tradeId: String(body.trade_id || body.tradeId || ""),
        gold: Number(body.gold || 0),
        itemUids: Array.isArray(body.item_uids || body.itemUids) ? (body.item_uids || body.itemUids) : [],
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/trade/lock" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const out = await directTrade.lockTrade({
        accountKey: bearer.key,
        tradeId: String(body.trade_id || body.tradeId || ""),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/trade/confirm" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const out = await directTrade.confirmTrade({
        accountKey: bearer.key,
        tradeId: String(body.trade_id || body.tradeId || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/trade/cancel" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const out = await directTrade.cancelTrade({
        accountKey: bearer.key,
        tradeId: String(body.trade_id || body.tradeId || ""),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/mailbox" && req.method === "GET") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const { charId } = resolveEconomyIds(bearer, {}, fullUrl.searchParams);
      const mail = await store.listMail({ charId });
      jsonResponse(req, res, 200, { ok: true, mail }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/mailbox/claim" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.claimMail({
        accountKey: bearer.key,
        serverId,
        charId,
        mailId: String(body.mail_id || body.mailId || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/codex" && req.method === "GET") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const { serverId } = resolveEconomyIds(bearer, {}, fullUrl.searchParams);
      const entries = await store.listCodex({ accountKey: bearer.key, serverId });
      jsonResponse(req, res, 200, { ok: true, entries }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/codex/kill" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId } = resolveEconomyIds(bearer, body);
      const out = await store.recordCodexKill({
        accountKey: bearer.key,
        serverId,
        monsterKind: String(body.monster_id || body.monsterKind || ""),
        count: Number(body.count || 1),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/codex/donate" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.donateGearToCodex({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: String(body.item_uid || body.itemUid || ""),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/stash" && req.method === "GET") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const { serverId } = resolveEconomyIds(bearer, {}, fullUrl.searchParams);
      const summary = await store.getStashSummary({ accountKey: bearer.key, serverId });
      jsonResponse(req, res, 200, { ok: true, ...summary }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/stash/gold" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.transferStashGold({
        accountKey: bearer.key,
        serverId,
        charId,
        amount: Number(body.amount || 0),
        action: String(body.direction || body.action || "deposit") === "withdraw" ? "withdraw" : "deposit",
        idempotencyKey: req.headers["idempotency-key"] ? String(req.headers["idempotency-key"]) : undefined,
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/stash/transfer" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.transferStash({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: String(body.item_uid || body.itemUid || ""),
        action: String(body.direction || body.action || "deposit") === "withdraw" ? "withdraw" : "deposit",
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/shop/catalog" && req.method === "GET") {
    jsonResponse(req, res, 200, { ok: true, items: diamondShop.listCatalog() }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/shop/buy" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await diamondShop.buy({
        accountKey: bearer.key,
        serverId,
        charId,
        productId: String(body.product_id || body.productId || ""),
        qty: Number(body.qty || 1),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/shop/redeem-vip" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await diamondShop.redeemVipTicket({
        accountKey: bearer.key,
        serverId,
        charId,
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/tower/clear" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.clearTowerFloor({
        accountKey: bearer.key,
        serverId,
        charId,
        floor: Number(body.floor || 1),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/mentor/bind" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.bindMentor({
        serverId,
        mentorCharId: String(body.mentor_char_id || body.mentorCharId || ""),
        discipleCharId: String(body.disciple_char_id || body.discipleCharId || charId),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/events/weekly" && req.method === "GET") {
    jsonResponse(req, res, 200, { ok: true, weekly: getWeeklyEventState() }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/siege/status" && req.method === "GET") {
    jsonResponse(req, res, 200, { ok: true, siege: realmSim.getSiegeState() }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/rankings" && req.method === "GET") {
    try {
      const serverId = String(fullUrl.searchParams.get("server_id") || "sukhothai").toLowerCase();
      const category = String(fullUrl.searchParams.get("category") || "cp").toLowerCase();
      const limit = Number(fullUrl.searchParams.get("limit") || 20);
      const rankings = store.getLiveRankings({ serverId, category, limit });
      jsonResponse(req, res, 200, { ok: true, serverId, category, rankings }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auction/list" && req.method === "GET") {
    try {
      const serverId = String(fullUrl.searchParams.get("server_id") || "sukhothai").toLowerCase();
      const q = String(fullUrl.searchParams.get("q") || "");
      const auctions = store.listAuctions({ serverId, q });
      jsonResponse(req, res, 200, { ok: true, serverId, auctions }, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auction/create" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.createAuction({
        accountKey: bearer.key,
        serverId,
        charId,
        itemUid: String(body.item_uid || body.itemUid || ""),
        startPrice: Number(body.start_price ?? body.startPrice ?? 100),
        buyoutPrice: Number(body.buyout_price ?? body.buyoutPrice ?? 0),
        durationHours: Number(body.duration_hours ?? body.durationHours ?? 12),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/auction/bid" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId, charId } = resolveEconomyIds(bearer, body);
      const out = await store.placeAuctionBid({
        accountKey: bearer.key,
        serverId,
        charId,
        auctionId: String(body.auction_id || body.auctionId || ""),
        bidAmount: Number(body.bid_amount ?? body.bidAmount ?? 0),
        buyout: Boolean(body.buyout),
        idempotencyKey: getIdempotencyKey(req, body),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message, code: err.code }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/payments/packages" && req.method === "GET") {
    jsonResponse(
      req,
      res,
      200,
      {
        ok: true,
        packages: [
          { id: "gem_99", priceThb: 99, diamonds: 120, bonusLabel: "เริ่มต้น +20%" },
          { id: "gem_299", priceThb: 299, diamonds: 380, bonusLabel: "นิยม +27%" },
          { id: "gem_599", priceThb: 599, diamonds: 820, bonusLabel: "คุ้มค่า +37%" },
          { id: "gem_1490", priceThb: 1490, diamonds: 2200, bonusLabel: "แพ็ก VIP +48%" },
          { id: "gem_2990", priceThb: 2990, diamonds: 4800, bonusLabel: "มหาจักรพรรดิ +60%" },
        ],
      },
      { "Cache-Control": "no-store" },
    );
    return;
  }

  if (urlPath === "/api/payments/webhook" && req.method === "POST") {
    if (!PAYMENT_WEBHOOK_SECRET) {
      jsonResponse(req, res, 503, { ok: false, error: "PAYMENT_WEBHOOK_SECRET not configured" }, { "Cache-Control": "no-store" });
      return;
    }
    try {
      const rawBody = await readRawBody(req);
      const sigHeader = String(req.headers["x-tlo-signature"] || req.headers["stripe-signature"] || "").trim();
      let candidateHex = sigHeader.replace(/^sha256=/i, "");
      if (sigHeader.includes("v1=")) {
        const m = /v1=([a-f0-9]{64})/i.exec(sigHeader);
        if (m) candidateHex = m[1];
      }
      const expectedHex = crypto.createHmac("sha256", PAYMENT_WEBHOOK_SECRET).update(rawBody).digest("hex");
      const candBuf = Buffer.from(candidateHex, "hex");
      const expBuf = Buffer.from(expectedHex, "hex");
      if (candBuf.length !== expBuf.length || !crypto.timingSafeEqual(candBuf, expBuf)) {
        jsonResponse(req, res, 401, { ok: false, error: "Invalid webhook signature" }, { "Cache-Control": "no-store" });
        return;
      }
      const payload = JSON.parse(rawBody || "{}");
      const out = await store.creditPaymentTopup({
        accountKey: String(payload.accountKey || payload.account_key || "").toLowerCase(),
        serverId: String(payload.serverId || payload.server_id || "sukhothai").toLowerCase(),
        diamonds: Number(payload.diamonds || 0),
        provider: String(payload.provider || "promptpay"),
        externalTxnId: String(payload.externalTxnId || payload.txnId || payload.id || ""),
        amountThb: Number(payload.amountThb || payload.amount_thb || 0),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  // ONLINE SHARED GUILDS
  if (urlPath === "/api/guild/list" && req.method === "GET") {
    const srv = String(fullUrl.searchParams.get("server_id") || "sukhothai").trim().toLowerCase();
    jsonResponse(req, res, 200, { ok: true, guilds: store.listGuilds(srv) }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/guild/create" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId } = resolveEconomyIds(bearer, body);
      const out = await store.createOnlineGuild({
        serverId,
        accountKey: bearer.key,
        memberName: String(body.member_name || bearer.acc.username || "ผู้กล้า"),
        name: String(body.name || ""),
        motto: String(body.motto || ""),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/guild/join" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const { serverId } = resolveEconomyIds(bearer, body);
      const out = await store.joinOnlineGuild({
        serverId,
        guildId: String(body.guild_id || ""),
        accountKey: bearer.key,
        memberName: String(body.member_name || bearer.acc.username || "ผู้กล้า"),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/guild/donate" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const out = await store.donateOnlineGuild({
        guildId: String(body.guild_id || ""),
        amount: Number(body.amount || 100),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  if (urlPath === "/api/guild/leave" && req.method === "POST") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    try {
      const body = await readJsonBody(req);
      const out = await store.leaveOnlineGuild({
        guildId: String(body.guild_id || ""),
        accountKey: bearer.key,
        memberName: String(body.member_name || bearer.acc.username || ""),
      });
      jsonResponse(req, res, 200, out, { "Cache-Control": "no-store" });
    } catch (err) {
      jsonResponse(req, res, err.status || 400, { ok: false, error: err.message }, { "Cache-Control": "no-store" });
    }
    return;
  }

  // CHARACTER CLOUD SLOTS
  if (urlPath === "/api/characters" && req.method === "GET") {
    const db = readAccountsDb();
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    jsonResponse(req, res, 200, { ok: true, characters: Array.isArray(bearer.acc.characters) ? bearer.acc.characters : [] }, { "Cache-Control": "no-store" });
    return;
  }

  if (urlPath === "/api/characters" && req.method === "POST") {
    try {
      const db = readAccountsDb();
      const bearer = requireBearer(req, res, db);
      if (!bearer) return;
      const { acc } = bearer;
      const body = await readJsonBody(req);
      const slotIdx = Number(body.slot_index);
      const displayName = String(body.display_name || "").replace(/[\x00-\x1f\x7f]/g, "").trim();
      const heroClass = String(body.hero_class || "muaythai").trim().toLowerCase();
      const serverIdRaw = String(body.server_id || "suwannaphum").trim().toLowerCase();
      if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx > 3) {
        jsonResponse(req, res, 400, { ok: false, error: "ช่องตัวละครไม่ถูกต้อง (0-3)" });
        return;
      }
      if (displayName.length < 2 || displayName.length > 20 || /[<>]/.test(displayName)) {
        jsonResponse(req, res, 400, { ok: false, error: "ชื่อตัวละครต้องยาว 2–20 ตัวอักษร และไม่มีอักขระพิเศษ < >" });
        return;
      }
      if (!ALLOWED_HERO_CLASSES.has(heroClass)) {
        recordSecurityAlert("char_tamper", clientIp, `Invalid hero_class=${heroClass} by ${acc.username}`);
        jsonResponse(req, res, 400, { ok: false, error: "อาชีพตัวละครไม่ถูกต้อง" });
        return;
      }
      const serverId = ALLOWED_SERVER_IDS.has(serverIdRaw) ? serverIdRaw : "suwannaphum";
      const parsedLevel = Number(body.level);
      const level = Number.isFinite(parsedLevel) ? Math.min(60, Math.max(1, Math.trunc(parsedLevel))) : 1;
      const isRealmScoped = serverId === "sukhothai" || serverId === "ayutthaya";
      if (!Array.isArray(acc.characters)) acc.characters = [];
      const sameSlot = (c) =>
        isRealmScoped
          ? Number(c.slot_index) === slotIdx && String(c.server_id || "") === serverId
          : Number(c.slot_index) === slotIdx && !["sukhothai", "ayutthaya"].includes(String(c.server_id || ""));
      const existingSlot = acc.characters.find(sameSlot);
      const rawCharId = String(body.character_id || "").trim();
      const charId = existingSlot && existingSlot.character_id
        ? String(existingSlot.character_id)
        : (CHAR_ID_RE.test(rawCharId) ? rawCharId : crypto.randomBytes(16).toString("hex"));

      // Server-authoritative gold: ignore body.gold / body.diamonds
      const authState = await store.getCharacterState({
        accountKey: bearer.key,
        serverId,
        charId,
        defaults: { name: displayName, classId: heroClass, level },
      });
      const gold = Math.max(0, Math.trunc(Number(authState.character.gold || 0)));

      let payloadData = existingSlot?.payload || undefined;
      if (body.payload && typeof body.payload === "object") {
        const serialized = JSON.stringify(body.payload);
        if (serialized.length <= 20000) {
          payloadData = JSON.parse(serialized);
          if (payloadData && typeof payloadData === "object") {
            payloadData.gold = gold;
          }
        }
      }

      const entry = {
        slot_index: slotIdx,
        character_id: charId,
        display_name: displayName,
        hero_class: heroClass,
        server_id: serverId,
        level,
        gold,
        ...(payloadData ? { payload: payloadData } : {}),
        updated_at: new Date().toISOString(),
      };
      acc.characters = acc.characters.filter((c) => !sameSlot(c));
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
    const bearer = requireBearer(req, res, db);
    if (!bearer) return;
    const slotIdx = Number(urlPath.slice("/api/characters/".length));
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx > 3) {
      jsonResponse(req, res, 400, { ok: false, error: "ช่องตัวละครไม่ถูกต้อง" });
      return;
    }
    const serverIdFilter = String(fullUrl.searchParams.get("server_id") || "").trim().toLowerCase();
    bearer.acc.characters = (Array.isArray(bearer.acc.characters) ? bearer.acc.characters : []).filter((c) => {
      if (Number(c.slot_index) !== slotIdx) return true;
      if (serverIdFilter) return String(c.server_id || "").toLowerCase() !== serverIdFilter;
      return false;
    });
    writeAccountsDb(db);
    jsonResponse(req, res, 200, { ok: true, characters: bearer.acc.characters }, { "Cache-Control": "no-store" });
    return;
  }

  const filePath = safeResolveStatic(req.url);
  if (!filePath) {
    if (urlPath === "/" || urlPath === "/index.html") { htmlResponse(res, 200, renderStatusHtml(req)); return; }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...securityHeaders(false) });
    res.end("404 Not Found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    ...securityHeaders(false),
    ...getCorsHeaders(req, false),
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  });
  if (req.method === "HEAD") { res.end(); return; }
  fs.createReadStream(filePath).pipe(res);
});

const realmSim = createRealmSim({
  verifyToken,
  readAccountsDb,
  store,
  disableIpLimit: Boolean(options.disableIpLimit ?? options.disableRateLimit),
  maxConnsPerIp: Number(options.maxConnsPerIp ?? 2),
});

server.on("upgrade", (req, socket, head) => {
  const reqUrl = String(req.url || "/");
  if (reqUrl.startsWith("/ws/realm")) {
    const origin = String(req.headers.origin || "");
    const isLocalOrigin = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
    if (origin && !ALLOWED_EXACT_ORIGINS.has(origin) && !isLocalOrigin) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    handleRealmUpgrade(req, socket, head, realmSim);
    return;
  }

  const upstream = net.connect(GODOT_WS_PORT, "127.0.0.1");
  activeSockets += 1;
  let decremented = false;
  const cleanup = () => {
    if (!decremented) { decremented = true; activeSockets = Math.max(0, activeSockets - 1); }
    if (!socket.destroyed) socket.destroy();
    if (!upstream.destroyed) upstream.destroy();
  };
  upstream.on("connect", () => {
    let rawHeaders = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) rawHeaders += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    rawHeaders += "\r\n";
    upstream.write(rawHeaders);
    if (head && head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => cleanup());
  socket.on("error", cleanup);
  upstream.on("close", cleanup);
  socket.on("close", cleanup);
});

const start = () =>
  new Promise((resolve) => {
    void (async () => {
      if (DATABASE_URL && !fs.existsSync(ACCOUNTS_PATH)) {
        const snapAcc = await store.loadKvSnapshot?.("accounts_db");
        if (snapAcc?.accounts) atomicWriteJson(ACCOUNTS_PATH, snapAcc);
      }
      if (DATABASE_URL && !fs.existsSync(SERVER_STATE_PATH)) {
        const snapSt = await store.loadKvSnapshot?.("server_state");
        if (snapSt && typeof snapSt === "object") atomicWriteJson(SERVER_STATE_PATH, snapSt);
      }
      startGodotServer();
      server.listen(PORT, HOST, () => {
        const addr = server.address();
        const listenPort = typeof addr === "object" && addr ? addr.port : PORT;
        console.log(`[gateway] Thai Legends Online GM & Auth Gateway listening on http://${HOST}:${listenPort}`);
        console.log(`[gateway] Persistent Data Dir: ${DATA_DIR}`);
        resolve({ port: listenPort, host: HOST });
      });
    })();
  });

const stop = async () => {
  realmSim.stop();
  if (godotProc && !godotProc.killed) godotProc.kill("SIGTERM");
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(() => resolve()));
  await store.close?.();
};

return {
  server,
  store,
  marketplace,
  directTrade,
  diamondShop,
  realmSim,
  buildAdminSnapshot,
  start,
  stop,
};
}

const isMainModule = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMainModule) {
  const app = createGatewayApp();
  process.on("SIGINT", async () => { await app.stop(); process.exit(0); });
  process.on("SIGTERM", async () => { await app.stop(); process.exit(0); });
  app.start();
}
