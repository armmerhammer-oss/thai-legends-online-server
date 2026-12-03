import crypto from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 16384;

function encodeFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len <= 65535) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    throw new Error("Frame too large");
  }
  return Buffer.concat([header, payloadBuf]);
}

export function handleRealmUpgrade(req, socket, head, sim) {
  const key = String(req.headers["sec-websocket-key"] || "").trim();
  const upgrade = String(req.headers.upgrade || "").toLowerCase();
  if (!key || upgrade !== "websocket") {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }

  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );

  let closed = false;
  let buffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

  const sendJson = (obj) => {
    if (closed || socket.destroyed) return;
    try {
      const payload = Buffer.from(JSON.stringify(obj), "utf8");
      if (payload.length > MAX_PAYLOAD_BYTES) return;
      socket.write(encodeFrame(0x1, payload));
    } catch {
      closeConn();
    }
  };

  const closeConn = (code = 1000) => {
    if (closed) return;
    closed = true;
    try {
      if (!socket.destroyed) {
        const b = Buffer.allocUnsafe(2);
        b.writeUInt16BE(code, 0);
        socket.end(encodeFrame(0x8, b));
      }
    } catch {
      // ignore
    }
    sim.detach(conn);
  };

  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const clientIp = fwd || String(req.socket?.remoteAddress || "unknown");
  const conn = sim.attach(sendJson, closeConn, clientIp);

  const processBuffer = () => {
    while (buffer.length >= 2 && !closed) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        closeConn(1009);
        socket.destroy();
        return;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        closeConn(1009);
        socket.destroy();
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (buffer.length < totalLen) return;

      const payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const raw = buffer.subarray(offset + 4, totalLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = raw[i] ^ mask[i & 3];
        }
      } else {
        buffer.copy(payload, 0, offset, totalLen);
      }

      buffer = buffer.subarray(totalLen);

      if (opcode === 0x8) {
        closeConn(1000);
        return;
      }
      if (opcode === 0x9) {
        if (!socket.destroyed) {
          socket.write(encodeFrame(0xA, payload));
        }
        continue;
      }
      if (opcode === 0x1) {
        try {
          const msg = JSON.parse(payload.toString("utf8"));
          if (msg && typeof msg === "object") {
            sim.onMessage(conn, msg);
          }
        } catch {
          // ignore malformed JSON
        }
      }
    }
  };

  socket.on("data", (chunk) => {
    if (buffer.length + chunk.length > MAX_PAYLOAD_BYTES * 2) {
      closeConn(1009);
      socket.destroy();
      return;
    }
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    processBuffer();
  });

  socket.on("close", () => {
    if (!closed) {
      closed = true;
      sim.detach(conn);
    }
  });
  socket.on("error", () => {
    if (!closed) {
      closed = true;
      sim.detach(conn);
    }
  });

  if (buffer.length > 0) processBuffer();
}
