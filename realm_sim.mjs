const VALID_CLASSES = new Set(["muaythai", "swordsman", "archer", "mage"]);
const VALID_ANIMS = new Set(["idle", "run", "attack1", "attack2", "skill", "roar", "hit", "talk", "showcase"]);

const ROOM_MAX_PLAYERS = 30;
const MAX_SPEED_PER_SEC = 1.6 * 7.8 * 2.4;
const HIT_RANGE_CAP = 16;
const HIT_DAMAGE_CAP = 400;
const HITS_PER_SEC_CAP = 6;
const LOOT_RADIUS = 20;
const WORLD_RADIUS_CAP = 75;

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

function createRoomMonsters() {
  return MONSTER_TEMPLATES.map((t) => ({
    ...t,
    hp: t.maxHp,
    dead: false,
    respawnAt: 0,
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
  let nextPlayerSeq = 1;
  let tick = 0;

  const ensureOpenRoom = () => {
    let idx = 1;
    while (true) {
      const name = idx === 1 ? "บ้านศิลา" : `บ้านศิลา ${idx}`;
      let room = rooms.get(name);
      if (!room) {
        room = {
          name,
          players: new Map(),
          monsters: createRoomMonsters(),
        };
        rooms.set(name, room);
      }
      if (room.players.size < ROOM_MAX_PLAYERS) {
        return room;
      }
      idx += 1;
    }
  };

  const serializePlayer = (p) => ({
    id: p.id,
    name: p.name,
    classId: p.classId,
    x: Number(p.x.toFixed(3)),
    z: Number(p.z.toFixed(3)),
    yaw: Number(p.yaw.toFixed(3)),
    anim: p.anim,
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
        hitWindowStart: Date.now(),
        hitCountInWindow: 0,
      };
    },

    detach(conn) {
      if (!conn || !conn.room) return;
      const room = conn.room;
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
              conn.accountKey = key;
            }
          }
        }

        const safeName = sanitizeText(msg.name, 18) || `ผู้กล้า #${conn.id.slice(2)}`;
        conn.name = safeName;
        conn.classId = VALID_CLASSES.has(msg.classId) ? msg.classId : "muaythai";
        conn.lastMoveAt = now;

        const room = ensureOpenRoom();
        conn.room = room;
        room.players.set(conn.id, conn);

        const players = [];
        for (const p of room.players.values()) players.push(serializePlayer(p));
        const monsters = room.monsters.map(serializeMonster);

        conn.send({
          type: "welcome",
          id: conn.id,
          room: room.name,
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
        monster.hp = Math.max(0, monster.hp - cappedDmg);
        if (monster.hp <= 0) {
          monster.dead = true;
          monster.respawnAt = now + monster.respawnSec * 1000;
          for (const other of room.players.values()) {
            const pDist = Math.hypot(other.x - monster.x, other.z - monster.z);
            if (pDist <= LOOT_RADIUS) {
              other.send({
                type: "loot",
                monsterId: monster.id,
                gold: monster.gold,
                exp: monster.exp,
              });
            }
          }
        }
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
        const text = sanitizeText(msg.text, 120);
        if (!text) return;
        broadcastRoom(room, { type: "chat", from: conn.name, text });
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

      if (type === "trade_offer") {
        const target = room.players.get(String(msg.targetId || ""));
        if (!target || target.id === conn.id) return;
        const gold = Math.max(0, Math.min(999999, Math.trunc(Number(msg.gold) || 0)));
        const rawItem = msg.item && typeof msg.item === "object" ? msg.item : null;
        const item = rawItem
          ? {
              id: sanitizeText(rawItem.id, 48),
              nameTh: sanitizeText(rawItem.nameTh, 48),
              slot: sanitizeText(rawItem.slot, 16),
              rarity: sanitizeText(rawItem.rarity, 16),
              level: Math.max(1, Math.min(60, Math.trunc(Number(rawItem.level) || 1))),
              plus: Math.max(0, Math.min(15, Math.trunc(Number(rawItem.plus) || 0))),
              atkBonus: Math.max(0, Math.min(5000, Math.trunc(Number(rawItem.atkBonus) || 0))),
              hpBonus: Math.max(0, Math.min(20000, Math.trunc(Number(rawItem.hpBonus) || 0))),
              mpBonus: Math.max(0, Math.min(20000, Math.trunc(Number(rawItem.mpBonus) || 0))),
            }
          : null;
        const tradeId = `tr_${now.toString(36)}_${conn.id}`;
        target.send({
          type: "trade_offer",
          tradeId,
          fromId: conn.id,
          fromName: conn.name,
          gold,
          item,
        });
        return;
      }

      if (type === "trade_respond") {
        const target = room.players.get(String(msg.targetId || ""));
        if (!target || target.id === conn.id) return;
        const gold = Math.max(0, Math.min(999999, Math.trunc(Number(msg.gold) || 0)));
        const rawItem = msg.item && typeof msg.item === "object" ? msg.item : null;
        const item = rawItem
          ? {
              id: sanitizeText(rawItem.id, 48),
              nameTh: sanitizeText(rawItem.nameTh, 48),
              slot: sanitizeText(rawItem.slot, 16),
              rarity: sanitizeText(rawItem.rarity, 16),
              level: Math.max(1, Math.min(60, Math.trunc(Number(rawItem.level) || 1))),
              plus: Math.max(0, Math.min(15, Math.trunc(Number(rawItem.plus) || 0))),
              atkBonus: Math.max(0, Math.min(5000, Math.trunc(Number(rawItem.atkBonus) || 0))),
              hpBonus: Math.max(0, Math.min(20000, Math.trunc(Number(rawItem.hpBonus) || 0))),
              mpBonus: Math.max(0, Math.min(20000, Math.trunc(Number(rawItem.mpBonus) || 0))),
            }
          : null;
        const resultPayload = {
          type: "trade_result",
          tradeId: sanitizeText(msg.tradeId, 48),
          fromId: conn.id,
          fromName: conn.name,
          targetId: target.id,
          targetName: target.name,
          accept: Boolean(msg.accept),
          gold,
          item,
        };
        target.send(resultPayload);
        conn.send(resultPayload);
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
