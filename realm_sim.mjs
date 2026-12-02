const VALID_CLASSES = new Set(["muaythai", "swordsman", "archer", "mage", "brahmin"]);
const VALID_ANIMS = new Set([
  "idle",
  "run",
  "attack1",
  "attack2",
  "skill",
  "roar",
  "hit",
  "talk",
  "showcase",
  "lightfoot1",
  "lightfoot2",
  "meditate",
  "jump",
]);

const ROOM_MAX_PLAYERS = 30;
const MAX_SPEED_PER_SEC = 1.6 * 7.8 * 2.4;
const HIT_RANGE_CAP = 16;
const HIT_DAMAGE_CAP = 400;
const HITS_PER_SEC_CAP = 6;
const LOOT_RADIUS = 20;
const WORLD_RADIUS_CAP = 75;
const WARP_PORTAL_RADIUS = 4.5;

const PORTAL_ANCHORS = {
  ban_sila_town: [
    { targetMapId: "bamboo_forest", x: 18, z: 2, sx: -32, sz: 0 },
    { targetMapId: "mist_valley", x: 15, z: -14, sx: -32, sz: 4 },
    { targetMapId: "himmapan_temple", x: -15, z: -14, sx: 0, sz: 32 },
    { targetMapId: "faction_warground", x: -10, z: 15, sx: 0, sz: 30 },
    { targetMapId: "himmapan_tower", x: -18, z: -2, sx: 0, sz: 20 },
  ],
  bamboo_forest: [
    { targetMapId: "ban_sila_town", x: -40, z: 0, sx: 14, sz: 2 },
    { targetMapId: "mist_valley", x: 40, z: -2, sx: -32, sz: 4 },
  ],
  mist_valley: [
    { targetMapId: "bamboo_forest", x: -40, z: 4, sx: 34, sz: -2 },
    { targetMapId: "ban_sila_town", x: -36, z: 18, sx: 12, sz: -10 },
    { targetMapId: "himmapan_temple", x: 38, z: -4, sx: 0, sz: 32 },
  ],
  himmapan_temple: [
    { targetMapId: "mist_valley", x: -10, z: 40, sx: 30, sz: -4 },
    { targetMapId: "ban_sila_town", x: 10, z: 40, sx: -12, sz: -10 },
    { targetMapId: "faction_warground", x: 34, z: 8, sx: 0, sz: 30 },
  ],
  faction_warground: [
    { targetMapId: "ban_sila_town", x: 0, z: 38, sx: -8, sz: 10 },
    { targetMapId: "himmapan_temple", x: -32, z: 0, sx: 28, sz: 8 },
  ],
  himmapan_tower: [{ targetMapId: "ban_sila_town", x: 0, z: 27, sx: -14, sz: -2 }],
};

export function getWeeklyEventState(nowMs = Date.now()) {
  // UTC+7 Bangkok day/hour
  const th = new Date(nowMs + 7 * 3600_000);
  const day = th.getUTCDay(); // 0=Sun, 6=Sat
  const mins = th.getUTCHours() * 60 + th.getUTCMinutes();
  const isNewMoonSat = day === 6 && mins >= 20 * 60 && mins <= 22 * 60;
  const isFactionWarSun = day === 0 && mins >= 20 * 60 && mins <= 21 * 60 + 30;
  return {
    nightOfNewMoon: isNewMoonSat,
    factionWar: isFactionWarSun,
    expMult: isNewMoonSat ? 1.5 : 1.0,
    dropMult: isNewMoonSat ? 2.0 : 1.0,
  };
}

const MONSTER_TEMPLATES = [
  { id: "boar_0", kind: "wild_boar", x: 21, z: 5, maxHp: 135, gold: 28, exp: 38, respawnSec: 8.5 },
  { id: "boar_1", kind: "wild_boar", x: 25, z: -4, maxHp: 135, gold: 28, exp: 38, respawnSec: 8.5 },
  { id: "boar_2", kind: "wild_boar", x: 29, z: 9, maxHp: 135, gold: 28, exp: 38, respawnSec: 8.5 },
  { id: "boar_3", kind: "wild_boar", x: 22, z: 16, maxHp: 135, gold: 28, exp: 38, respawnSec: 8.5 },
  { id: "boar_4", kind: "wild_boar", x: 33, z: 2, maxHp: 135, gold: 28, exp: 38, respawnSec: 8.5 },
  { id: "yaksha_0", kind: "forest_yaksha", x: 34, z: -10, maxHp: 260, gold: 55, exp: 74, respawnSec: 11.0 },
  { id: "yaksha_1", kind: "forest_yaksha", x: 39, z: -3, maxHp: 260, gold: 55, exp: 74, respawnSec: 11.0 },
  { id: "yaksha_2", kind: "forest_yaksha", x: 36, z: 12, maxHp: 260, gold: 55, exp: 74, respawnSec: 11.0 },
  { id: "boss_demon_buffalo", kind: "demon_buffalo", x: 27, z: -28, maxHp: 1150, gold: 260, exp: 360, respawnSec: 22.0 },
  { id: "boss_yaksha_overlord", kind: "yaksha_overlord", x: -32, z: -26, maxHp: 2600, gold: 780, exp: 1850, respawnSec: 30.0 },
];

function createRoomMonsters(mapId = "legacy") {
  return MONSTER_TEMPLATES.map((t) => ({
    ...t,
    hp: t.maxHp,
    dead: false,
    respawnAt: 0,
    isBoss: t.kind === "demon_buffalo" || t.kind === "yaksha_overlord",
    dmgByConn: Object.create(null),
  }));
}

function sanitizeText(raw, maxLen) {
  return String(raw || "")
    .replace(/[\x00-\x1f\x7f<>]/g, "")
    .trim()
    .slice(0, maxLen);
}

export function createRealmSim({ verifyToken, readAccountsDb } = {}) {
  const rooms = new Map();
  const activeAccountConns = new Map();
  const reconnectGrace = new Map();
  let nextPlayerSeq = 1;
  let tick = 0;

  const ensureRoomFor = (serverId = "", mapId = "", channelId = "") => {
    if (!mapId) {
      let idx = 1;
      while (true) {
        const name = idx === 1 ? "บ้านศิลา" : `บ้านศิลา ${idx}`;
        let room = rooms.get(name);
        if (!room) {
          room = {
            name,
            serverId: "default",
            mapId: "ban_sila_town",
            channelId: String(idx),
            players: new Map(),
            monsters: createRoomMonsters("legacy"),
          };
          rooms.set(name, room);
        }
        if (room.players.size < ROOM_MAX_PLAYERS) {
          return room;
        }
        idx += 1;
      }
    }
    const key = `${serverId || "sukhothai"}:${mapId}:${channelId || "ch1"}`;
    let room = rooms.get(key);
    if (!room) {
      room = {
        name: key,
        serverId: serverId || "sukhothai",
        mapId,
        channelId: channelId || "ch1",
        players: new Map(),
        monsters: createRoomMonsters(mapId),
      };
      rooms.set(key, room);
    }
    return room;
  };

  const serializePlayer = (p) => ({
    id: p.id,
    name: p.name,
    classId: p.classId,
    x: Number(p.x.toFixed(3)),
    z: Number(p.z.toFixed(3)),
    yaw: Number(p.yaw.toFixed(3)),
    anim: p.anim,
    stallTitle: p.stallTitle || "",
  });

  const serializeMonster = (m) => ({
    id: m.id,
    hp: m.hp,
    maxHp: m.maxHp,
    dead: m.dead,
  });

  const broadcastRoom = (room, payload, excludeId = null) => {
    for (const other of room.players.values()) {
      if (excludeId && other.id === excludeId) continue;
      other.send(payload);
    }
  };

  const interval = setInterval(() => {
    tick += 1;
    const now = Date.now();
    for (const room of rooms.values()) {
      if (room.players.size === 0) continue;
      for (const m of room.monsters) {
        if (m.dead && now >= m.respawnAt) {
          m.dead = false;
          m.hp = m.maxHp;
        }
      }
      const players = [];
      for (const p of room.players.values()) players.push(serializePlayer(p));
      const monsters = room.monsters.map(serializeMonster);
      broadcastRoom(room, { type: "snap", tick, players, monsters });
    }
  }, 100);
  if (typeof interval.unref === "function") interval.unref();

  return {
    rooms,
    attach(send, close) {
      return {
        id: `p_${nextPlayerSeq++}`,
        send,
        close,
        joined: false,
        room: null,
        accountKey: null,
        name: "ผู้กล้าบ้านศิลา",
        classId: "muaythai",
        x: 0,
        z: 2.5,
        yaw: Math.PI,
        anim: "idle",
        lastMoveAt: Date.now(),
        lastTownScrollAt: 0,
        lastMegaphoneAt: 0,
        stallTitle: "",
        hitWindowStart: Date.now(),
        hitCountInWindow: 0,
      };
    },

    detach(conn) {
      if (!conn || !conn.room) return;
      const room = conn.room;
      if (conn.accountKey) {
        if (activeAccountConns.get(conn.accountKey) === conn) {
          activeAccountConns.delete(conn.accountKey);
        }
        reconnectGrace.set(conn.accountKey, {
          roomKey: room.name,
          x: conn.x,
          z: conn.z,
          expiresAt: Date.now() + 60_000,
        });
      }
      if (room.players.delete(conn.id)) {
        broadcastRoom(room, { type: "leave", id: conn.id });
      }
      conn.room = null;
    },

    onMessage(conn, msg) {
      const now = Date.now();
      const type = String(msg.type || "");

      if (type === "hello") {
        if (conn.joined) return;
        conn.joined = true;

        conn.accountKey = null;
        if (msg.token && typeof verifyToken === "function" && typeof readAccountsDb === "function") {
          const claims = verifyToken(String(msg.token));
          if (claims && claims.sub) {
            const db = readAccountsDb();
            const key = String(claims.sub).toLowerCase();
            const acc = db?.accounts?.[key];
            if (
              acc &&
              (acc.status || "active") === "active" &&
              Number(claims.tv || 1) === Number(acc.token_version || 1)
            ) {
              if (acc.active_session_id && claims.sid && claims.sid !== acc.active_session_id) {
                conn.send({ type: "session_replaced", message: "บัญชีนี้ถูกเข้าสู่ระบบจากอุปกรณ์อื่นแล้ว" });
                conn.close?.();
                return;
              }
              conn.accountKey = key;
            }
          }
        }

        if (conn.accountKey) {
          const prevConn = activeAccountConns.get(conn.accountKey);
          if (prevConn && prevConn !== conn) {
            try {
              prevConn.send({ type: "session_replaced", message: "มีการเข้าสู่ระบบซ้อนจากหน้าจออื่น" });
              prevConn.close?.();
            } catch {}
          }
          activeAccountConns.set(conn.accountKey, conn);
        }

        const safeName = sanitizeText(msg.name, 18) || `ผู้กล้า #${conn.id.slice(2)}`;
        conn.name = safeName;
        conn.classId = VALID_CLASSES.has(msg.classId) ? msg.classId : "muaythai";
        conn.lastMoveAt = now;

        const grace = conn.accountKey ? reconnectGrace.get(conn.accountKey) : null;
        let room;
        if (grace && grace.expiresAt > now && rooms.has(grace.roomKey) && !msg.mapId) {
          room = rooms.get(grace.roomKey);
          conn.x = grace.x;
          conn.z = grace.z;
          reconnectGrace.delete(conn.accountKey);
        } else {
          room = ensureRoomFor(msg.serverId, msg.mapId, msg.channelId);
        }
        conn.room = room;
        room.players.set(conn.id, conn);

        const players = [];
        for (const p of room.players.values()) players.push(serializePlayer(p));
        const monsters = room.monsters.map(serializeMonster);

        conn.send({
          type: "welcome",
          id: conn.id,
          room: room.name,
          mapId: room.mapId,
          weeklyEvent: getWeeklyEventState(now),
          players,
          monsters,
        });

        broadcastRoom(room, { type: "join", player: serializePlayer(conn) }, conn.id);
        return;
      }

      if (!conn.joined || !conn.room) return;
      const room = conn.room;

      if (type === "move") {
        const nx = Number(msg.x);
        const nz = Number(msg.z);
        const yaw = Number(msg.yaw);
        if (!Number.isFinite(nx) || !Number.isFinite(nz)) return;

        const dt = Math.min(1.0, Math.max(0.05, (now - conn.lastMoveAt) / 1000));
        conn.lastMoveAt = now;

        const dx = nx - conn.x;
        const dz = nz - conn.z;
        const dist = Math.hypot(dx, dz);
        const maxStep = MAX_SPEED_PER_SEC * dt;

        let cx = nx;
        let cz = nz;
        if (dist > maxStep && dist > 0.0001) {
          cx = conn.x + (dx / dist) * maxStep;
          cz = conn.z + (dz / dist) * maxStep;
        }
        const r = Math.hypot(cx, cz);
        if (r > WORLD_RADIUS_CAP) {
          cx = (cx / r) * WORLD_RADIUS_CAP;
          cz = (cz / r) * WORLD_RADIUS_CAP;
        }

        conn.x = cx;
        conn.z = cz;
        if (Number.isFinite(yaw)) conn.yaw = yaw;
        if (VALID_ANIMS.has(msg.anim)) conn.anim = msg.anim;
        return;
      }

      if (type === "hit") {
        if (now - conn.hitWindowStart >= 1000) {
          conn.hitWindowStart = now;
          conn.hitCountInWindow = 0;
        }
        conn.hitCountInWindow += 1;
        if (conn.hitCountInWindow > HITS_PER_SEC_CAP) return;

        const monster = room.monsters.find((m) => m.id === msg.monsterId);
        if (!monster || monster.dead) return;
        const dist = Math.hypot(conn.x - monster.x, conn.z - monster.z);
        if (dist > HIT_RANGE_CAP) return;

        const cappedDmg = Math.max(1, Math.min(HIT_DAMAGE_CAP, Math.round(Number(msg.dmg) || 0)));
        const applied = Math.min(monster.hp, cappedDmg);
        monster.hp = Math.max(0, monster.hp - applied);
        monster.dmgByConn[conn.id] = (monster.dmgByConn[conn.id] || 0) + applied;
        if (monster.hp <= 0) {
          monster.dead = true;
          monster.respawnAt = now + monster.respawnSec * 1000;
          let mvpId = conn.id;
          let topDmg = -1;
          for (const [cid, dVal] of Object.entries(monster.dmgByConn)) {
            if (dVal > topDmg) {
              topDmg = dVal;
              mvpId = cid;
            }
          }
          for (const other of room.players.values()) {
            const pDist = Math.hypot(other.x - monster.x, other.z - monster.z);
            const dealtPct = (monster.dmgByConn[other.id] || 0) / Math.max(1, monster.maxHp);
            const qualifies = monster.isBoss ? dealtPct >= 0.02 || other.id === conn.id : pDist <= LOOT_RADIUS;
            if (qualifies) {
              other.send({
                type: "loot",
                monsterId: monster.id,
                gold: monster.gold,
                exp: monster.exp,
                isMvp: other.id === mvpId,
              });
            }
          }
          monster.dmgByConn = Object.create(null);
        }
        return;
      }

      if (type === "warp") {
        const targetMapId = String(msg.targetMapId || "");
        const mode = String(msg.mode || "portal");
        if (mode === "town_scroll") {
          if (now - conn.lastTownScrollAt < 60_000) {
            conn.send({ type: "error", code: "warp_cooldown", message: "ใบวาร์ปกลับเมืองติดคูลดาวน์ 60 วินาที" });
            return;
          }
          conn.lastTownScrollAt = now;
          const townRoom = ensureRoomFor(room.serverId, "ban_sila_town", room.channelId);
          room.players.delete(conn.id);
          broadcastRoom(room, { type: "leave", id: conn.id });
          conn.x = 0;
          conn.z = 2.5;
          conn.room = townRoom;
          townRoom.players.set(conn.id, conn);
          conn.send({ type: "warped", mapId: "ban_sila_town", x: conn.x, z: conn.z });
          return;
        }
        const portals = PORTAL_ANCHORS[room.mapId] || [];
        const matched = portals.find(
          (p) => p.targetMapId === targetMapId && Math.hypot(conn.x - p.x, conn.z - p.z) <= WARP_PORTAL_RADIUS,
        );
        if (!matched) {
          conn.send({ type: "error", code: "warp_out_of_range", message: "อยู่นอกระยะประตูวาร์ป (> 4.5m)" });
          return;
        }
        const nextRoom = ensureRoomFor(room.serverId, matched.targetMapId, room.channelId);
        room.players.delete(conn.id);
        broadcastRoom(room, { type: "leave", id: conn.id });
        conn.x = matched.sx;
        conn.z = matched.sz;
        conn.room = nextRoom;
        nextRoom.players.set(conn.id, conn);
        conn.send({ type: "warped", mapId: matched.targetMapId, x: conn.x, z: conn.z });
        return;
      }

      if (type === "chat") {
        if (!conn.accountKey) {
          conn.send({ type: "error", code: "login_required" });
          return;
        }
        if (typeof readAccountsDb === "function") {
          const db = readAccountsDb();
          const acc = db?.accounts?.[conn.accountKey];
          if (acc && Number(acc.mute_until || 0) > now) {
            conn.send({ type: "error", code: "muted" });
            return;
          }
        }
        const channel = ["world", "map", "party", "guild", "whisper"].includes(String(msg.channel || ""))
          ? String(msg.channel)
          : "map";
        const text = sanitizeText(msg.text, 120);
        if (!text) return;
        const payload = { type: "chat", channel, from: conn.name, text };
        if (channel === "world") {
          for (const r of rooms.values()) broadcastRoom(r, payload);
        } else if (channel === "whisper") {
          const targetName = sanitizeText(msg.targetName, 24).toLowerCase();
          for (const r of rooms.values()) {
            for (const p of r.players.values()) {
              if (p.name.toLowerCase() === targetName || p.id === conn.id) p.send(payload);
            }
          }
        } else {
          broadcastRoom(room, payload);
        }
        return;
      }

      if (type === "megaphone") {
        if (!conn.accountKey) {
          conn.send({ type: "error", code: "login_required" });
          return;
        }
        if (now - conn.lastMegaphoneAt < 30_000) {
          conn.send({ type: "error", code: "megaphone_cooldown", message: "โข่งยุทธภพติดคูลดาวน์ 30 วินาที" });
          return;
        }
        const text = sanitizeText(msg.text, 100);
        if (!text) return;
        conn.lastMegaphoneAt = now;
        for (const r of rooms.values()) {
          broadcastRoom(r, { type: "marquee", text: `[โข่งยุทธภพ] ${conn.name}: ${text}` });
        }
        return;
      }

      if (type === "stall_open" || type === "stall_close") {
        conn.stallTitle = type === "stall_open" ? sanitizeText(msg.title || "ร้านค้าจอมยุทธ์", 32) : "";
        broadcastRoom(room, { type: "stall_update", id: conn.id, name: conn.name, stallTitle: conn.stallTitle });
        return;
      }

      if (type === "party_invite") {
        const target = room.players.get(String(msg.targetId || ""));
        if (!target || target.id === conn.id) return;
        target.send({
          type: "party_invite",
          fromId: conn.id,
          fromName: conn.name,
          fromClass: conn.classId,
        });
        return;
      }

      if (type === "party_accept") {
        const leader = room.players.get(String(msg.leaderId || ""));
        if (!leader || leader.id === conn.id) return;
        const joinedPayload = {
          type: "party_joined",
          leaderId: leader.id,
          leaderName: leader.name,
          leaderClass: leader.classId,
          memberId: conn.id,
          memberName: conn.name,
          memberClass: conn.classId,
        };
        leader.send(joinedPayload);
        conn.send(joinedPayload);
        return;
      }

      if (type === "party_leave") {
        broadcastRoom(room, { type: "party_leave", memberId: conn.id, memberName: conn.name });
        return;
      }

      if (type === "trade_offer" || type === "trade_respond") {
        conn.send({
          type: "error",
          code: "use_escrow_api",
          message: "ระบบปิดการเทรดผ่าน WS เพื่อความปลอดภัย กรุณาใช้ /api/trade/* Escrow API",
        });
        return;
      }

      if (type === "guild_announce") {
        const guildName = sanitizeText(msg.guildName, 24);
        const text = sanitizeText(msg.text, 100);
        if (!guildName || !text) return;
        broadcastRoom(room, { type: "chat", from: `[กิลด์ ${guildName}] ${conn.name}`, text });
      }
    },

    stop() {
      clearInterval(interval);
    },
  };
}
