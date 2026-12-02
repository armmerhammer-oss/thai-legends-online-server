import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";

const PG_PROTOCOL_V3 = 196608;
const PG_SSL_REQUEST = 80877103;

function encodeString(str) {
  return Buffer.from(`${str}\0`, "utf8");
}

function buildStartupPacket(user, database) {
  const parts = [
    encodeString("user"),
    encodeString(user),
    encodeString("database"),
    encodeString(database),
    encodeString("client_encoding"),
    encodeString("UTF8"),
    encodeString("application_name"),
    encodeString("thai-legends-pg-lite"),
    Buffer.from([0]),
  ];
  const body = Buffer.concat(parts);
  const pkt = Buffer.alloc(8 + body.length);
  pkt.writeInt32BE(pkt.length, 0);
  pkt.writeInt32BE(PG_PROTOCOL_V3, 4);
  body.copy(pkt, 8);
  return pkt;
}

function buildSslRequestPacket() {
  const pkt = Buffer.alloc(8);
  pkt.writeInt32BE(8, 0);
  pkt.writeInt32BE(PG_SSL_REQUEST, 4);
  return pkt;
}

function buildTypedMessage(typeChar, payload) {
  const pkt = Buffer.alloc(5 + payload.length);
  pkt.writeUInt8(typeChar.charCodeAt(0), 0);
  pkt.writeInt32BE(4 + payload.length, 1);
  payload.copy(pkt, 5);
  return pkt;
}

export function formatPgParam(val) {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
  if (typeof val === "number") {
    return Number.isFinite(val) ? String(val) : "NULL";
  }
  if (val instanceof Date) {
    return `'${val.toISOString().replace(/'/g, "''")}'::timestamptz`;
  }
  if (typeof val === "object") {
    const clean = JSON.stringify(val).replace(/\0/g, "").replace(/'/g, "''");
    return `'${clean}'`;
  }
  const clean = String(val).replace(/\0/g, "").replace(/'/g, "''");
  return `'${clean}'`;
}

export function interpolateSqlParams(sql, params = []) {
  if (!Array.isArray(params) || params.length === 0) return String(sql);
  let out = "";
  let i = 0;
  let inSingle = false;
  const text = String(sql);
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      out += ch;
      if (inSingle && text[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      inSingle = !inSingle;
      i += 1;
      continue;
    }
    if (!inSingle && ch === "$") {
      const m = /^\$(\d+)\b/.exec(text.slice(i));
      if (m) {
        const idx = Number(m[1]) - 1;
        out += idx >= 0 && idx < params.length ? formatPgParam(params[idx]) : m[0];
        i += m[0].length;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function buildScramClientFirst(nonce = crypto.randomBytes(18).toString("base64")) {
  const clientFirstBare = `n=,r=${nonce}`;
  return { nonce, clientFirstBare, message: `n,,${clientFirstBare}` };
}

export function computeScramProof({ password, clientFirstBare, clientNonce, serverFirstMessage }) {
  const attrs = Object.create(null);
  for (const part of String(serverFirstMessage).split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) attrs[part.slice(0, eq)] = part.slice(eq + 1);
  }
  const serverNonce = attrs.r || "";
  const saltB64 = attrs.s || "";
  const iterations = Math.max(1, Number(attrs.i || 4096));
  if (!serverNonce.startsWith(clientNonce)) {
    throw new Error("Invalid SCRAM server nonce prefix");
  }
  const salt = Buffer.from(saltB64, "base64");
  const saltedPassword = crypto.pbkdf2Sync(String(password || ""), salt, iterations, 32, "sha256");
  const clientKey = crypto.createHmac("sha256", saltedPassword).update("Client Key").digest();
  const storedKey = crypto.createHash("sha256").update(clientKey).digest();
  const serverKey = crypto.createHmac("sha256", saltedPassword).update("Server Key").digest();

  const clientFinalNoProof = `c=biws,r=${serverNonce}`;
  const authMessage = `${clientFirstBare},${serverFirstMessage},${clientFinalNoProof}`;
  const clientSig = crypto.createHmac("sha256", storedKey).update(authMessage).digest();
  const clientProof = Buffer.alloc(clientKey.length);
  for (let i = 0; i < clientKey.length; i += 1) {
    clientProof[i] = clientKey[i] ^ clientSig[i];
  }
  const expectedServerSig = crypto.createHmac("sha256", serverKey).update(authMessage).digest("base64");
  return {
    clientFinalMessage: `${clientFinalNoProof},p=${clientProof.toString("base64")}`,
    expectedServerSig,
  };
}

function parsePgCell(str, typeOid) {
  if (typeOid === 16) return str === "t" || str === "true";
  if (typeOid === 20 || typeOid === 21 || typeOid === 23 || typeOid === 700 || typeOid === 701) {
    const n = Number(str);
    return Number.isNaN(n) ? str : n;
  }
  if (typeOid === 114 || typeOid === 3802) {
    try {
      return JSON.parse(str);
    } catch {
      return str;
    }
  }
  return str;
}

class PgLiteConnection {
  constructor(connectionString) {
    const u = new URL(connectionString);
    this.host = u.hostname || "127.0.0.1";
    this.port = Number(u.port || 5432);
    this.user = decodeURIComponent(u.username || "postgres");
    this.password = decodeURIComponent(u.password || "");
    this.database = decodeURIComponent((u.pathname || "/postgres").replace(/^\//, "")) || "postgres";
    this.sslMode = (u.searchParams.get("sslmode") || "prefer").toLowerCase();
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.connected = false;
    this.closed = false;
    this.queue = Promise.resolve();
    this.activeWaiter = null;
  }

  async connect() {
    if (this.connected && this.socket && !this.socket.destroyed) return;
    this.closed = false;
    const rawSocket = await new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.host, port: this.port }, () => resolve(s));
      s.once("error", reject);
    });

    let sock = rawSocket;
    if (this.sslMode !== "disable") {
      const sslChoice = await new Promise((resolve, reject) => {
        const onData = (chunk) => {
          rawSocket.off("error", onErr);
          resolve(chunk.toString("ascii", 0, 1));
        };
        const onErr = (err) => {
          rawSocket.off("data", onData);
          reject(err);
        };
        rawSocket.once("data", onData);
        rawSocket.once("error", onErr);
        rawSocket.write(buildSslRequestPacket());
      });
      if (sslChoice === "S") {
        sock = await new Promise((resolve, reject) => {
          const tlsSock = tls.connect(
            {
              socket: rawSocket,
              servername: this.host,
              rejectUnauthorized: this.sslMode === "verify-full",
            },
            () => resolve(tlsSock),
          );
          tlsSock.once("error", reject);
        });
      } else if (this.sslMode === "require" || this.sslMode === "verify-full") {
        rawSocket.destroy();
        throw new Error("Postgres server refused TLS connection");
      }
    }

    this.socket = sock;
    this.buf = Buffer.alloc(0);

    let scramCtx = null;
    await new Promise((resolve, reject) => {
      this.activeWaiter = {
        fields: [],
        rows: [],
        error: null,
        resolve: () => {
          this.connected = true;
          resolve();
        },
        reject,
        onAuth: (payload) => {
          const code = payload.readInt32BE(0);
          if (code === 0) return;
          if (code === 3) {
            this.socket.write(buildTypedMessage("p", encodeString(this.password)));
          } else if (code === 5) {
            const salt = payload.subarray(4, 8);
            const inner = crypto.createHash("md5").update(this.password + this.user).digest("hex");
            const outer = crypto.createHash("md5").update(Buffer.concat([Buffer.from(inner, "utf8"), salt])).digest("hex");
            this.socket.write(buildTypedMessage("p", encodeString(`md5${outer}`)));
          } else if (code === 10) {
            scramCtx = buildScramClientFirst();
            const mech = encodeString("SCRAM-SHA-256");
            const initialBytes = Buffer.from(scramCtx.message, "utf8");
            const lenBuf = Buffer.alloc(4);
            lenBuf.writeInt32BE(initialBytes.length, 0);
            this.socket.write(buildTypedMessage("p", Buffer.concat([mech, lenBuf, initialBytes])));
          } else if (code === 11 && scramCtx) {
            const serverFirstMessage = payload.subarray(4).toString("utf8");
            const proof = computeScramProof({
              password: this.password,
              clientFirstBare: scramCtx.clientFirstBare,
              clientNonce: scramCtx.nonce,
              serverFirstMessage,
            });
            scramCtx.expectedServerSig = proof.expectedServerSig;
            this.socket.write(buildTypedMessage("p", Buffer.from(proof.clientFinalMessage, "utf8")));
          } else if (code === 12) {
            // AuthenticationSASLFinal; wait for AuthOK + ReadyForQuery
          } else {
            throw new Error(`Unsupported PG auth method: ${code}`);
          }
        },
      };

      sock.on("data", (chunk) => this.handleData(chunk));
      sock.on("error", (err) => this.handleClose(err));
      sock.on("close", () => this.handleClose(new Error("Postgres socket closed")));
      sock.write(buildStartupPacket(this.user, this.database));
    });
  }

  handleClose(err) {
    this.connected = false;
    this.closed = true;
    const w = this.activeWaiter;
    if (w) {
      this.activeWaiter = null;
      w.reject(err || new Error("Postgres connection closed"));
    }
  }

  handleData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 5) {
      const msgType = String.fromCharCode(this.buf[0]);
      const msgLen = this.buf.readInt32BE(1);
      const totalLen = 1 + msgLen;
      if (this.buf.length < totalLen) break;
      const payload = this.buf.subarray(5, totalLen);
      this.buf = this.buf.subarray(totalLen);
      this.dispatchMessage(msgType, payload);
    }
  }

  dispatchMessage(msgType, payload) {
    const w = this.activeWaiter;
    if (!w) return;
    try {
      if (msgType === "R" && w.onAuth) {
        w.onAuth(payload);
      } else if (msgType === "T") {
        const colCount = payload.readInt16BE(0);
        let off = 2;
        const fields = [];
        for (let i = 0; i < colCount; i += 1) {
          const nul = payload.indexOf(0, off);
          const name = payload.toString("utf8", off, nul);
          off = nul + 1;
          const dataTypeOid = payload.readUInt32BE(off + 6);
          off += 18;
          fields.push({ name, dataTypeOid });
        }
        w.fields = fields;
      } else if (msgType === "D") {
        const colCount = payload.readInt16BE(0);
        let off = 2;
        const row = {};
        for (let i = 0; i < colCount; i += 1) {
          const valLen = payload.readInt32BE(off);
          off += 4;
          const f = w.fields[i] || { name: `col_${i}`, dataTypeOid: 25 };
          if (valLen < 0) {
            row[f.name] = null;
          } else {
            const raw = payload.toString("utf8", off, off + valLen);
            off += valLen;
            row[f.name] = parsePgCell(raw, f.dataTypeOid);
          }
        }
        w.rows.push(row);
      } else if (msgType === "E") {
        let off = 0;
        let msg = "PostgreSQL error";
        while (off < payload.length) {
          const code = String.fromCharCode(payload[off]);
          off += 1;
          if (code === "\0") break;
          const nul = payload.indexOf(0, off);
          const val = payload.toString("utf8", off, nul < 0 ? payload.length : nul);
          off = nul < 0 ? payload.length : nul + 1;
          if (code === "M") msg = val;
        }
        w.error = new Error(msg);
      } else if (msgType === "Z") {
        this.activeWaiter = null;
        if (w.error) w.reject(w.error);
        else w.resolve({ rows: w.rows, rowCount: w.rows.length });
      }
    } catch (err) {
      this.activeWaiter = null;
      w.reject(err);
    }
  }

  query(sql, params = []) {
    const run = async () => {
      if (!this.connected || this.closed || !this.socket || this.socket.destroyed) {
        await this.connect();
      }
      const expanded = interpolateSqlParams(sql, params);
      return await new Promise((resolve, reject) => {
        this.activeWaiter = {
          fields: [],
          rows: [],
          error: null,
          resolve,
          reject,
        };
        this.socket.write(buildTypedMessage("Q", encodeString(expanded)));
      });
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  async end() {
    this.closed = true;
    this.connected = false;
    if (this.socket && !this.socket.destroyed) {
      try {
        this.socket.write(buildTypedMessage("X", Buffer.alloc(0)));
        this.socket.end();
      } catch {}
    }
  }
}

export function createPgLitePool(connectionString) {
  const conn = new PgLiteConnection(connectionString);
  return {
    query: (sql, params = []) => conn.query(sql, params),
    end: () => conn.end(),
  };
}
