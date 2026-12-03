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
const HIT_DAMAGE_CAP = 4500;
const HITS_PER_SEC_CAP = 6;
const LOOT_RADIUS = 20;
const PARTY_LOOT_RADIUS = 42;
const WORLD_RADIUS_CAP = 75;
const WARP_PORTAL_RADIUS = 4.5;
const LEASH_HOME_DIST = 26;

const MAP_SAFE_ZONES = {
  ban_sila_town: [{ x: 0, z: 0, radius: 999 }],
  bamboo_forest: [{ x: -32, z: 0, radius: 9.5 }],
  mist_valley: [{ x: -32, z: 4, radius: 9.5 }],
  himmapan_temple: [{ x: 0, z: 32, radius: 9.5 }],
  faction_warground: [{ x: 0, z: 30, radius: 9.5 }],
  naga_cavern: [{ x: 0, z: 30, radius: 9.5 }],
  ayothaya_citadel: [{ x: 0, z: 34, radius: 9.5 }],
};

function isPosInSafeZone(mapId, x, z) {
  const zones = MAP_SAFE_ZONES[mapId];
  if (!zones) return false;
  for (const sz of zones) {
    if (Math.hypot(x - sz.x, z - sz.z) <= sz.radius) return true;
  }
  return false;
}

const PORTAL_ANCHORS = {
  ban_sila_town: [
    { targetMapId: "bamboo_forest", x: 18, z: 2, sx: -32, sz: 0 },
    { targetMapId: "mist_valley", x: 15, z: -14, sx: -32, sz: 4 },
    { targetMapId: "himmapan_temple", x: -15, z: -14, sx: 0, sz: 32 },
    { targetMapId: "faction_warground", x: -10, z: 15, sx: 0, sz: 30 },
    { targetMapId: "himmapan_tower", x: -18, z: -2, sx: 0, sz: 20 },
    { targetMapId: "naga_cavern", x: 6, z: -20, sx: 0, sz: 30 },
    { targetMapId: "ayothaya_citadel", x: -6, z: 20, sx: 0, sz: 34 },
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
    { targetMapId: "naga_cavern", x: 0, z: -38, sx: 0, sz: 30 },
  ],
  faction_warground: [
    { targetMapId: "ban_sila_town", x: 0, z: 38, sx: -8, sz: 10 },
    { targetMapId: "himmapan_temple", x: -32, z: 0, sx: 28, sz: 8 },
    { targetMapId: "ayothaya_citadel", x: 32, z: 0, sx: 0, sz: 34 },
  ],
  himmapan_tower: [{ targetMapId: "ban_sila_town", x: 0, z: 27, sx: -14, sz: -2 }],
  naga_cavern: [
    { targetMapId: "himmapan_temple", x: 0, z: 36, sx: 0, sz: -28 },
    { targetMapId: "ban_sila_town", x: -18, z: 32, sx: 6, sz: -14 },
    { targetMapId: "ayothaya_citadel", x: 0, z: -36, sx: 0, sz: 34 },
  ],
  ayothaya_citadel: [
    { targetMapId: "naga_cavern", x: 0, z: 40, sx: 0, sz: -28 },
    { targetMapId: "ban_sila_town", x: -16, z: 36, sx: -6, sz: 14 },
  ],
  party_raid: [{ targetMapId: "ban_sila_town", x: 0, z: 26, sx: 0, sz: 2.5 }],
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

const MONSTER_STATS = {
  wild_boar: { maxHp: 180, gold: 5, exp: 45, respawnSec: 7.0, aggroType: "passive", aggroRange: 8.5, packLinkRadius: 0, moveSpeed: 4.2, isBoss: false },
  bamboo_monkey: { maxHp: 360, gold: 8, exp: 92, respawnSec: 8.0, aggroType: "passive", aggroRange: 8.5, packLinkRadius: 0, moveSpeed: 4.8, isBoss: false },
  forest_viper: { maxHp: 640, gold: 13, exp: 165, respawnSec: 8.5, aggroType: "aggressive", aggroRange: 11.0, packLinkRadius: 0, moveSpeed: 4.9, isBoss: false },
  iron_boar: { maxHp: 980, gold: 18, exp: 250, respawnSec: 9.5, aggroType: "pack_link", aggroRange: 11.0, packLinkRadius: 16.5, moveSpeed: 4.2, isBoss: false },
  mini_golden_boar: { maxHp: 4200, gold: 85, exp: 880, respawnSec: 300, aggroType: "aggressive", aggroRange: 15.0, packLinkRadius: 0, moveSpeed: 4.4, isBoss: true },
  mist_wraith: { maxHp: 1280, gold: 22, exp: 340, respawnSec: 9.0, aggroType: "aggressive", aggroRange: 11.0, packLinkRadius: 0, moveSpeed: 4.5, isBoss: false },
  forest_yaksha: { maxHp: 1850, gold: 30, exp: 490, respawnSec: 10.0, aggroType: "pack_link", aggroRange: 11.0, packLinkRadius: 16.5, moveSpeed: 4.2, isBoss: false },
  silver_fang_fiend: { maxHp: 2750, gold: 42, exp: 720, respawnSec: 10.5, aggroType: "aggressive", aggroRange: 11.0, packLinkRadius: 0, moveSpeed: 5.0, isBoss: false },
  swamp_naga_spawn: { maxHp: 3800, gold: 54, exp: 980, respawnSec: 11.0, aggroType: "pack_link", aggroRange: 11.0, packLinkRadius: 16.5, moveSpeed: 4.2, isBoss: false },
  demon_buffalo: { maxHp: 24000, gold: 420, exp: 4800, respawnSec: 900, aggroType: "aggressive", aggroRange: 15.0, packLinkRadius: 0, moveSpeed: 4.4, isBoss: true },
  crimson_yaksha: { maxHp: 5400, gold: 72, exp: 1450, respawnSec: 11.0, aggroType: "pack_link", aggroRange: 11.0, packLinkRadius: 16.5, moveSpeed: 4.2, isBoss: false },
  shadow_kinnaree: { maxHp: 7100, gold: 92, exp: 1950, respawnSec: 11.5, aggroType: "aggressive", aggroRange: 11.0, packLinkRadius: 0, moveSpeed: 4.8, isBoss: false },
  temple_guardian: { maxHp: 9500, gold: 115, exp: 2600, respawnSec: 12.0, aggroType: "aggressive", aggroRange: 11.0, packLinkRadius: 0, moveSpeed: 4.2, isBoss: false },
  mini_naga_matriarch: { maxHp: 28000, gold: 650, exp: 7200, respawnSec: 600, aggroType: "aggressive", aggroRange: 15.0, packLinkRadius: 0, moveSpeed: 4.4, isBoss: true },
  yaksha_overlord: { maxHp: 68000, gold: 1500, exp: 18500, respawnSec: 1800, aggroType: "aggressive", aggroRange: 15.0, packLinkRadius: 0, moveSpeed: 4.4, isBoss: true },
  cavern_naga_lancer: { maxHp: 13500, gold: 155, exp: 3800, respawnSec: 12.0, aggroType: "aggressive", aggroRange: 12.0, packLinkRadius: 0, moveSpeed: 4.9, isBoss: false },
  abyssal_serpent: { maxHp: 18500, gold: 205, exp: 5200, respawnSec: 13.0, aggroType: "pack_link", aggroRange: 12.0, packLinkRadius: 16.5, moveSpeed: 5.0, isBoss: false },
  naga_emperor: { maxHp: 96000, gold: 2200, exp: 28000, respawnSec: 1800, aggroType: "aggressive", aggroRange: 16.0, packLinkRadius: 0, moveSpeed: 4.6, isBoss: true },
  citadel_warlord: { maxHp: 26000, gold: 270, exp: 7600, respawnSec: 14.0, aggroType: "aggressive", aggroRange: 12.5, packLinkRadius: 0, moveSpeed: 4.6, isBoss: false },
  royal_golem: { maxHp: 34000, gold: 360, exp: 10200, respawnSec: 15.0, aggroType: "aggressive", aggroRange: 12.5, packLinkRadius: 0, moveSpeed: 4.0, isBoss: false },
  ayothaya_sovereign: { maxHp: 145000, gold: 3800, exp: 45000, respawnSec: 2400, aggroType: "aggressive", aggroRange: 16.0, packLinkRadius: 0, moveSpeed: 4.7, isBoss: true },
};

const MAP_MONSTER_SPAWNS = {
  ban_sila_town: [],
  bamboo_forest: [
    { id: "boar_0", kind: "wild_boar", x: -12, z: 4 },
    { id: "boar_1", kind: "wild_boar", x: -6, z: -8 },
    { id: "boar_2", kind: "wild_boar", x: 2, z: 12 },
    { id: "boar_3", kind: "wild_boar", x: 8, z: -4 },
    { id: "boar_4", kind: "wild_boar", x: -16, z: -14 },
    { id: "monkey_0", kind: "bamboo_monkey", x: 10, z: 14 },
    { id: "monkey_1", kind: "bamboo_monkey", x: 18, z: 4 },
    { id: "viper_0", kind: "forest_viper", x: 14, z: -15 },
    { id: "viper_1", kind: "forest_viper", x: 22, z: 16 },
    { id: "iron_boar_0", kind: "iron_boar", x: 24, z: -6 },
    { id: "iron_boar_1", kind: "iron_boar", x: 28, z: 10 },
    { id: "iron_boar_2", kind: "iron_boar", x: 20, z: -18 },
    { id: "mini_golden_boar_0", kind: "mini_golden_boar", x: 32, z: -18 },
  ],
  mist_valley: [
    { id: "mist_wraith_0", kind: "mist_wraith", x: -14, z: -6 },
    { id: "mist_wraith_1", kind: "mist_wraith", x: -8, z: 14 },
    { id: "mist_wraith_2", kind: "mist_wraith", x: 0, z: -12 },
    { id: "yaksha_0", kind: "forest_yaksha", x: 6, z: 8 },
    { id: "yaksha_1", kind: "forest_yaksha", x: 12, z: -6 },
    { id: "yaksha_2", kind: "forest_yaksha", x: 18, z: 14 },
    { id: "silver_fang_0", kind: "silver_fang_fiend", x: 16, z: -16 },
    { id: "silver_fang_1", kind: "silver_fang_fiend", x: 24, z: 6 },
    { id: "swamp_naga_0", kind: "swamp_naga_spawn", x: -4, z: 24 },
    { id: "swamp_naga_1", kind: "swamp_naga_spawn", x: 8, z: 26 },
    { id: "mini_naga_matriarch_0", kind: "mini_naga_matriarch", x: 4, z: 32 },
    { id: "boss_demon_buffalo", kind: "demon_buffalo", x: 24, z: -24 },
  ],
  himmapan_temple: [
    { id: "crimson_yaksha_0", kind: "crimson_yaksha", x: -16, z: 10 },
    { id: "crimson_yaksha_1", kind: "crimson_yaksha", x: 16, z: 10 },
    { id: "crimson_yaksha_2", kind: "crimson_yaksha", x: 0, z: 12 },
    { id: "shadow_kinnaree_0", kind: "shadow_kinnaree", x: -22, z: -6 },
    { id: "shadow_kinnaree_1", kind: "shadow_kinnaree", x: 22, z: -6 },
    { id: "temple_guardian_0", kind: "temple_guardian", x: -12, z: -14 },
    { id: "temple_guardian_1", kind: "temple_guardian", x: 12, z: -14 },
    { id: "boss_yaksha_overlord", kind: "yaksha_overlord", x: 0, z: -26 },
  ],
  faction_warground: [
    { id: "war_yaksha_0", kind: "crimson_yaksha", x: -14, z: -6 },
    { id: "war_yaksha_1", kind: "crimson_yaksha", x: 14, z: -6 },
    { id: "war_guardian_0", kind: "temple_guardian", x: 0, z: -18 },
  ],
  himmapan_tower: [
    { id: "tower_fiend_0", kind: "silver_fang_fiend", x: -9, z: 4 },
    { id: "tower_fiend_1", kind: "silver_fang_fiend", x: 9, z: 4 },
    { id: "tower_guardian_0", kind: "temple_guardian", x: -8, z: -8 },
    { id: "tower_guardian_1", kind: "temple_guardian", x: 8, z: -8 },
    { id: "tower_floor_boss", kind: "mini_naga_matriarch", x: 0, z: -18 },
  ],
  naga_cavern: [
    { id: "cavern_lancer_0", kind: "cavern_naga_lancer", x: -14, z: 8 },
    { id: "cavern_lancer_1", kind: "cavern_naga_lancer", x: 14, z: 8 },
    { id: "cavern_serpent_0", kind: "abyssal_serpent", x: -12, z: -10 },
    { id: "cavern_serpent_1", kind: "abyssal_serpent", x: 12, z: -10 },
    { id: "boss_naga_emperor", kind: "naga_emperor", x: 0, z: -26 },
  ],
  ayothaya_citadel: [
    { id: "citadel_warlord_0", kind: "citadel_warlord", x: -15, z: 6 },
    { id: "citadel_warlord_1", kind: "citadel_warlord", x: 15, z: 6 },
    { id: "citadel_golem_0", kind: "royal_golem", x: -10, z: -10 },
    { id: "citadel_golem_1", kind: "royal_golem", x: 10, z: -10 },
    { id: "boss_ayothaya_sovereign", kind: "ayothaya_sovereign", x: 0, z: -28 },
  ],
  party_raid: [
    { id: "raid_serpent_0", kind: "abyssal_serpent", x: -10, z: 4 },
    { id: "raid_serpent_1", kind: "abyssal_serpent", x: 10, z: 4 },
    { id: "raid_boss_naga", kind: "naga_emperor", x: -8, z: -14 },
    { id: "raid_boss_sovereign", kind: "ayothaya_sovereign", x: 8, z: -18 },
  ],
};

function createRoomMonsters(mapId = "ban_sila_town") {
  const spawns = MAP_MONSTER_SPAWNS[mapId] || [];
  return spawns.map((s) => {
    const st = MONSTER_STATS[s.kind] || MONSTER_STATS.wild_boar;
    return {
      id: s.id,
      kind: s.kind,
      homeX: s.x,
      homeZ: s.z,
      x: s.x,
      z: s.z,
      yaw: 0,
      state: "idle",
      aggroAlerted: false,
      targetId: null,
      wanderTimer: 1.5 + Math.random() * 3.0,
      wanderX: s.x,
      wanderZ: s.z,
      hasWanderTarget: false,
      maxHp: st.maxHp,
      hp: st.maxHp,
      gold: st.gold,
      exp: st.exp,
      respawnSec: st.respawnSec,
      aggroType: st.aggroType,
      aggroRange: st.aggroRange,
      packLinkRadius: st.packLinkRadius,
      moveSpeed: st.moveSpeed,
      isBoss: st.isBoss,
      bossPhase: 1,
      dead: false,
      respawnAt: 0,
      dmgByConn: Object.create(null),
    };
  });
}

const SKILL_COOLDOWN_MS = {
  0: 140,
  1: 1100,
  2: 2100,
  3: 3100,
  4: 4400,
};

export function computeServerHitDamage(conn, requestedDmg, skillSlotRaw, now = Date.now()) {
  const slot = Math.max(0, Math.min(4, Math.trunc(Number(skillSlotRaw) || 0)));
  const cooldownMs = SKILL_COOLDOWN_MS[slot] ?? 140;
  if (!conn.skillLastCastAt) conn.skillLastCastAt = Object.create(null);
  const prevAt = Number(conn.skillLastCastAt[slot] || 0);
  const delta = now - prevAt;
  const inAoeBurstWindow = prevAt > 0 && delta >= 0 && delta <= 180;
  if (prevAt > 0 && !inAoeBurstWindow && delta < cooldownMs) {
    return { accepted: false, damage: 0, slot };
  }
  if (!inAoeBurstWindow) {
    conn.skillLastCastAt[slot] = now;
  }
  const lvl = Math.max(1, Math.min(120, Math.round(Number(conn.level) || 1)));
  const slotMult = slot >= 3 ? 2.4 : slot >= 1 ? 1.8 : 1.35;
  const levelCap = Math.min(HIT_DAMAGE_CAP, Math.round((260 + lvl * 85) * slotMult));
  const damage = Math.max(1, Math.min(levelCap, Math.round(Number(requestedDmg) || 0)));
  return { accepted: true, damage, slot };
}

export function rollServerLoot(monster, isMvp = false, rng = Math.random) {
  if (!monster?.isBoss) {
    return {
      bonusStones: rng() < 0.025 ? 1 : 0,
      bonusOptionStones: 0,
      bonusAntiBreak: 0,
    };
  }
  const phase = Number(monster.bossPhase || 1);
  const isWorldBoss = monster.kind === "yaksha_overlord" || monster.kind === "demon_buffalo" || monster.kind === "naga_emperor" || monster.kind === "ayothaya_sovereign";
  return {
    bonusStones: (phase >= 3 ? 2 : 1) + (isMvp ? 1 : 0),
    bonusOptionStones: isWorldBoss && isMvp ? 1 : rng() < 0.25 ? 1 : 0,
    bonusAntiBreak: isWorldBoss && isMvp && rng() < 0.04 ? 1 : 0,
  };
}

function sanitizeText(raw, maxLen) {
  return String(raw || "")
    .replace(/[\x00-\x1f\x7f<>]/g, "")
    .trim()
    .slice(0, maxLen);
}

const VALID_FACTIONS = new Set(["neutral", "order", "chaos"]);
const BOSS_LABELS = {
  mini_golden_boar: "หมูป่าทองคำ (Mini Boss)",
  mini_naga_matriarch: "นางพญานาคินี (Mini Boss)",
  demon_buffalo: "อสูรกระบือเหล็ก (World Boss)",
  yaksha_overlord: "ท้าวเวสสุวรรณยักษ์ (World Boss)",
  naga_emperor: "พญานาคราชจักรพรรดิ (Lv.58 Boss)",
  ayothaya_sovereign: "จอมทัพสุวรรณภูมิ (Lv.78 MVP)",
};
const CANONICAL_BOSSES = [
  { mapId: "bamboo_forest", monsterId: "mini_golden_boar_0", kind: "mini_golden_boar" },
  { mapId: "mist_valley", monsterId: "mini_naga_matriarch_0", kind: "mini_naga_matriarch" },
  { mapId: "mist_valley", monsterId: "boss_demon_buffalo", kind: "demon_buffalo" },
  { mapId: "himmapan_temple", monsterId: "boss_yaksha_overlord", kind: "yaksha_overlord" },
  { mapId: "naga_cavern", monsterId: "boss_naga_emperor", kind: "naga_emperor" },
  { mapId: "ayothaya_citadel", monsterId: "boss_ayothaya_sovereign", kind: "ayothaya_sovereign" },
];

export function createRealmSim({ verifyToken, readAccountsDb, store, maxConnsPerIp = 2, disableIpLimit = false } = {}) {
  const rooms = new Map();
  const activeAccountConns = new Map();
  const ipConns = new Map();
  const reconnectGrace = new Map();
  const parties = new Map();
  const factionWarScore = { order: 0, chaos: 0 };
  const guildSiege = {
    holderGuild: "",
    capturingGuild: "",
    captureProgress: 0,
    scores: Object.create(null),
    roundEndsAt: Date.now() + 600_000,
  };
  let nextPlayerSeq = 1;
  let nextPartySeq = 1;
  let tick = 0;

  const getSiegeState = () => ({
    holderGuild: guildSiege.holderGuild,
    capturingGuild: guildSiege.capturingGuild,
    captureProgress: guildSiege.captureProgress,
    scores: { ...guildSiege.scores },
    roundEndsAt: guildSiege.roundEndsAt,
  });

  const movePlayerToRoom = (playerConn, nextRoom, nx, nz) => {
    const oldRoom = playerConn.room;
    if (oldRoom) {
      if (playerConn.duelOpponentId) {
        const opp = oldRoom.players.get(playerConn.duelOpponentId);
        if (opp) {
          opp.duelOpponentId = "";
          opp.send({
            type: "duel_end",
            winnerId: opp.id,
            winnerName: opp.name,
            loserId: playerConn.id,
            loserName: playerConn.name,
            reason: "warp",
          });
        }
        playerConn.duelOpponentId = "";
      }
      oldRoom.players.delete(playerConn.id);
      broadcastRoom(oldRoom, { type: "leave", id: playerConn.id });
    }
    const rDist = Math.hypot(nx, nz);
    if (rDist > WORLD_RADIUS_CAP && rDist > 0.001) {
      nx = (nx / rDist) * WORLD_RADIUS_CAP;
      nz = (nz / rDist) * WORLD_RADIUS_CAP;
    }
    playerConn.x = nx;
    playerConn.z = nz;
    playerConn.room = nextRoom;
    nextRoom.players.set(playerConn.id, playerConn);
    broadcastRoom(nextRoom, { type: "join", player: serializePlayer(playerConn) }, playerConn.id);
    const nextPlayers = [];
    for (const p of nextRoom.players.values()) nextPlayers.push(serializePlayer(p));
    const nextMonsters = nextRoom.monsters.map(serializeMonster);
    playerConn.send({
      type: "warped",
      mapId: nextRoom.mapId,
      room: nextRoom.name,
      x: playerConn.x,
      z: playerConn.z,
      players: nextPlayers,
      monsters: nextMonsters,
    });
  };

  const leaveCurrentParty = (conn) => {
    if (!conn.partyId) return;
    const members = parties.get(conn.partyId);
    if (members) {
      members.delete(conn.id);
      if (members.size <= 1) {
        parties.delete(conn.partyId);
      }
    }
    conn.partyId = null;
  };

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
    stallItemsCount: Array.isArray(p.stallItems) ? p.stallItems.length : 0,
    faction: p.faction || "neutral",
    level: Number(p.level || 1),
    hp: Math.round(Number(p.hp || 100)),
    maxHp: Math.round(Number(p.maxHp || 100)),
    duelOpponentId: p.duelOpponentId || "",
    petId: p.petId || "",
    petSummoned: Boolean(p.petSummoned),
    mountId: p.mountId || "",
    mounted: Boolean(p.mounted),
  });

  const serializeMonster = (m) => ({
    id: m.id,
    hp: Math.round(m.hp),
    maxHp: m.maxHp,
    dead: m.dead,
    x: Number(m.x.toFixed(2)),
    z: Number(m.z.toFixed(2)),
    yaw: Number(m.yaw.toFixed(2)),
    state: m.state,
    bossPhase: Number(m.bossPhase || 1),
  });

  const stepMonsterAi = (room, m, dt) => {
    let target = null;
    const distHome = Math.hypot(m.x - m.homeX, m.z - m.homeZ);

    if (m.aggroAlerted && m.targetId) {
      const cand = room.players.get(m.targetId);
      if (cand && Math.hypot(cand.x - m.x, cand.z - m.z) <= m.aggroRange + 4 && distHome < LEASH_HOME_DIST) {
        target = cand;
      }
    }
    if (!target && m.aggroType !== "passive" && distHome < LEASH_HOME_DIST) {
      let bestDist = m.aggroRange;
      for (const p of room.players.values()) {
        const d = Math.hypot(p.x - m.x, p.z - m.z);
        if (d < bestDist) {
          bestDist = d;
          target = p;
        }
      }
      if (target) {
        m.aggroAlerted = true;
        m.targetId = target.id;
      }
    }

    if (target && distHome < LEASH_HOME_DIST) {
      m.hasWanderTarget = false;
      const dx = target.x - m.x;
      const dz = target.z - m.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.01) {
        m.yaw = Math.atan2(dx, dz);
      }
      if (dist > 2.2) {
        const step = Math.min(dist - 2.0, m.moveSpeed * dt);
        m.x += (dx / dist) * step;
        m.z += (dz / dist) * step;
        m.state = "pursue";
      } else {
        m.state = "idle";
      }
      return;
    }

    m.aggroAlerted = false;
    m.targetId = null;
    if (distHome > 1.2) {
      m.hasWanderTarget = false;
      const hx = m.homeX - m.x;
      const hz = m.homeZ - m.z;
      const hd = Math.hypot(hx, hz);
      if (hd > 0.1) {
        m.yaw = Math.atan2(hx, hz);
        const step = Math.min(hd, m.moveSpeed * 0.85 * dt);
        m.x += (hx / hd) * step;
        m.z += (hz / hd) * step;
        m.state = "reposition";
      }
      if (m.hp < m.maxHp) {
        m.hp = Math.min(m.maxHp, m.hp + m.maxHp * 0.35 * dt);
      }
      if (Math.hypot(m.x - m.homeX, m.z - m.homeZ) <= 1.3) {
        m.hp = m.maxHp;
      }
      return;
    }

    m.hp = m.maxHp;
    m.wanderTimer -= dt;
    if (!m.hasWanderTarget && m.wanderTimer <= 0) {
      const ang = Math.random() * Math.PI * 2;
      const rad = 1.4 + Math.random() * 2.1;
      m.wanderX = m.homeX + Math.cos(ang) * rad;
      m.wanderZ = m.homeZ + Math.sin(ang) * rad;
      m.hasWanderTarget = true;
    }
    if (m.hasWanderTarget) {
      const wx = m.wanderX - m.x;
      const wz = m.wanderZ - m.z;
      const wd = Math.hypot(wx, wz);
      if (wd <= 0.35) {
        m.hasWanderTarget = false;
        m.wanderTimer = 3.2 + Math.random() * 3.8;
        m.state = "idle";
      } else {
        m.yaw = Math.atan2(wx, wz);
        const step = Math.min(wd, m.moveSpeed * 0.4 * dt);
        m.x += (wx / wd) * step;
        m.z += (wz / wd) * step;
        m.state = "reposition";
      }
    } else {
      m.state = "idle";
    }
  };

  const broadcastRoom = (room, payload, excludeId = null) => {
    for (const other of room.players.values()) {
      if (excludeId && other.id === excludeId) continue;
      other.send(payload);
    }
  };

  const broadcastAllRooms = (payload) => {
    for (const r of rooms.values()) {
      broadcastRoom(r, payload);
    }
  };

  const collectBossTimers = (now) => {
    return CANONICAL_BOSSES.map((b) => {
      let alive = true;
      let remainingSec = 0;
      for (const r of rooms.values()) {
        if (r.mapId !== b.mapId) continue;
        const found = r.monsters.find((m) => m.id === b.monsterId);
        if (found) {
          alive = !found.dead;
          if (found.dead) {
            const rem = Math.max(0, Math.ceil((found.respawnAt - now) / 1000));
            remainingSec = Math.max(remainingSec, rem);
          }
        }
      }
      return {
        mapId: b.mapId,
        monsterId: b.monsterId,
        kind: b.kind,
        nameTh: BOSS_LABELS[b.kind] || b.kind,
        alive,
        remainingSec,
      };
    });
  };

  const interval = setInterval(() => {
    tick += 1;
    const now = Date.now();
    const dt = 0.1;
    const bossTimers = tick % 10 === 0 ? collectBossTimers(now) : null;
    for (const room of rooms.values()) {
      if (room.players.size === 0) continue;
      for (const m of room.monsters) {
        if (m.dead && now >= m.respawnAt) {
          m.dead = false;
          m.hp = m.maxHp;
          m.x = m.homeX;
          m.z = m.homeZ;
          m.yaw = 0;
          m.state = "idle";
          m.bossPhase = 1;
          m.aggroAlerted = false;
          m.targetId = null;
          m.hasWanderTarget = false;
          if (m.isBoss) {
            broadcastAllRooms({
              type: "marquee",
              text: `⚔ ${BOSS_LABELS[m.kind] || m.kind} จุติขึ้นแล้ว! รีบไปท้าทายชิงสมบัติระดับตำนาน!`,
            });
          }
        } else if (!m.dead) {
          stepMonsterAi(room, m, dt);
        }
      }
      const players = [];
      for (const p of room.players.values()) players.push(serializePlayer(p));
      const monsters = room.monsters.map(serializeMonster);
      if (bossTimers) {
        broadcastRoom(room, {
          type: "snap",
          tick,
          players,
          monsters,
          bossTimers,
          factionWarScore: { ...factionWarScore },
        });
      } else {
        broadcastRoom(room, { type: "snap", tick, players, monsters });
      }
    }
  }, 100);
  if (typeof interval.unref === "function") interval.unref();

  return {
    rooms,
    attach(send, close, ip = "unknown") {
      const conn = {
        id: `p_${nextPlayerSeq++}`,
        send,
        close,
        ip: String(ip || "unknown"),
        ipTracked: false,
        rejectedByIpLimit: false,
        joined: false,
        room: null,
        partyId: null,
        accountKey: null,
        name: "ผู้กล้าบ้านศิลา",
        classId: "muaythai",
        faction: "neutral",
        level: 1,
        hp: 100,
        maxHp: 100,
        duelOpponentId: "",
        lastPvpHitAt: 0,
        petId: "",
        petSummoned: false,
        mountId: "",
        mounted: false,
        x: 0,
        z: 2.5,
        yaw: Math.PI,
        anim: "idle",
        lastMoveAt: Date.now(),
        lastTownScrollAt: 0,
        lastMegaphoneAt: 0,
        lastSiegePulseAt: 0,
        charId: "",
        guildName: "",
        stallTitle: "",
        hitWindowStart: Date.now(),
        hitCountInWindow: 0,
        skillLastCastAt: Object.create(null),
      };

      if (!disableIpLimit && maxConnsPerIp > 0 && conn.ip && conn.ip !== "unknown") {
        let set = ipConns.get(conn.ip);
        if (set && set.size >= maxConnsPerIp) {
          conn.rejectedByIpLimit = true;
          queueMicrotask(() => {
            try {
              send({
                type: "error",
                code: "ip_connection_limit",
                message: `จำกัดสูงสุด ${maxConnsPerIp} จอต่อ 1 IP เพื่อป้องกันการฟาร์มบอท`,
              });
              close(4008);
            } catch {}
          });
          return conn;
        }
        if (!set) {
          set = new Set();
          ipConns.set(conn.ip, set);
        }
        set.add(conn);
        conn.ipTracked = true;
      }

      return conn;
    },

    detach(conn) {
      if (!conn) return;
      if (conn.ipTracked && conn.ip) {
        const set = ipConns.get(conn.ip);
        if (set) {
          set.delete(conn);
          if (set.size === 0) ipConns.delete(conn.ip);
        }
        conn.ipTracked = false;
      }
      leaveCurrentParty(conn);
      if (!conn.room) return;
      const room = conn.room;
      if (conn.duelOpponentId) {
        const opp = room.players.get(conn.duelOpponentId);
        if (opp) {
          opp.duelOpponentId = "";
          opp.send({
            type: "duel_end",
            winnerId: opp.id,
            winnerName: opp.name,
            loserId: conn.id,
            loserName: conn.name,
            reason: "disconnect",
          });
        }
        conn.duelOpponentId = "";
      }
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
      if (!conn || conn.rejectedByIpLimit) return;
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
        if (VALID_FACTIONS.has(msg.faction)) conn.faction = msg.faction;
        if (Number.isFinite(Number(msg.level))) conn.level = Math.max(1, Math.min(120, Math.round(Number(msg.level))));
        if (Number.isFinite(Number(msg.maxHp))) conn.maxHp = Math.max(50, Math.min(50000, Math.round(Number(msg.maxHp))));
        if (Number.isFinite(Number(msg.hp))) conn.hp = Math.max(1, Math.min(conn.maxHp, Math.round(Number(msg.hp))));
        else conn.hp = conn.maxHp;
        if (typeof msg.petId === "string") conn.petId = sanitizeText(msg.petId, 28);
        if (typeof msg.petSummoned === "boolean") conn.petSummoned = msg.petSummoned;
        if (typeof msg.mountId === "string") conn.mountId = sanitizeText(msg.mountId, 28);
        if (typeof msg.mounted === "boolean") conn.mounted = msg.mounted;
        if (typeof msg.charId === "string") conn.charId = sanitizeText(msg.charId, 64);
        if (typeof msg.guildName === "string") conn.guildName = sanitizeText(msg.guildName, 24);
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
          bossTimers: collectBossTimers(now),
          factionWarScore: { ...factionWarScore },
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

        const hitCheck = computeServerHitDamage(conn, msg.dmg, msg.skillSlot, now);
        if (!hitCheck.accepted) return;
        const applied = Math.min(monster.hp, hitCheck.damage);
        monster.hp = Math.max(0, monster.hp - applied);
        monster.aggroAlerted = true;
        monster.targetId = conn.id;
        monster.dmgByConn[conn.id] = (monster.dmgByConn[conn.id] || 0) + applied;

        if (monster.isBoss && monster.hp > 0) {
          const hpPct = monster.hp / Math.max(1, monster.maxHp);
          const curPhase = Number(monster.bossPhase || 1);
          const nextPhase = hpPct <= 0.3 ? Math.max(curPhase, 3) : hpPct <= 0.65 ? Math.max(curPhase, 2) : curPhase;
          if (nextPhase > curPhase) {
            monster.bossPhase = nextPhase;
            const bossTitle = BOSS_LABELS[monster.kind] || monster.kind;
            broadcastRoom(room, {
              type: "boss_phase",
              monsterId: monster.id,
              phase: nextPhase,
              labelTh:
                nextPhase >= 3
                  ? `⚡ ${bossTitle} เข้าสู่เฟส 3 (คลั่งสุดขีด!)`
                  : `🔥 ${bossTitle} เข้าสู่เฟส 2!`,
              hpPct: Number(hpPct.toFixed(3)),
            });
          }
        }

        if (monster.aggroType === "pack_link" && monster.packLinkRadius > 0) {
          for (const ally of room.monsters) {
            if (ally === monster || ally.dead) continue;
            if (
              ally.kind === monster.kind &&
              Math.hypot(ally.x - monster.x, ally.z - monster.z) <= monster.packLinkRadius
            ) {
              ally.aggroAlerted = true;
              ally.targetId = conn.id;
            }
          }
        }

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

          let partyInRoomCount = 1;
          if (conn.partyId) {
            const pSet = parties.get(conn.partyId);
            if (pSet) {
              let cnt = 0;
              for (const pid of pSet) {
                const mem = room.players.get(pid);
                if (mem && Math.hypot(mem.x - monster.x, mem.z - monster.z) <= PARTY_LOOT_RADIUS) {
                  cnt += 1;
                }
              }
              partyInRoomCount = Math.max(1, cnt);
            }
          }
          const partyExpMult = 1 + Math.min(0.45, (partyInRoomCount - 1) * 0.15);

          for (const other of room.players.values()) {
            const pDist = Math.hypot(other.x - monster.x, other.z - monster.z);
            const dealtPct = (monster.dmgByConn[other.id] || 0) / Math.max(1, monster.maxHp);
            const sameParty = Boolean(conn.partyId && other.partyId === conn.partyId && pDist <= PARTY_LOOT_RADIUS);
            const qualifies = sameParty || (monster.isBoss ? dealtPct >= 0.02 || other.id === conn.id : pDist <= LOOT_RADIUS);
            if (qualifies) {
              const isMvp = Boolean(monster.isBoss) && other.id === mvpId;
              const lootRoll = rollServerLoot(monster, isMvp);
              const expGrant = Math.round(monster.exp * (sameParty ? partyExpMult : 1));
              if (other.accountKey && other.charId && typeof store?.creditCombatReward === "function") {
                void store
                  .creditCombatReward({
                    accountKey: other.accountKey,
                    serverId: room.serverId || "sukhothai",
                    charId: other.charId,
                    gold: monster.gold,
                    exp: expGrant,
                    bonusStones: lootRoll.bonusStones,
                    bonusOptionStones: lootRoll.bonusOptionStones,
                    bonusAntiBreak: lootRoll.bonusAntiBreak,
                    monsterId: monster.id,
                    idempotencyKey: `kill_${room.name}_${monster.id}_${tick}_${other.id}`,
                  })
                  .catch(() => {});
              }
              other.send({
                type: "loot",
                monsterId: monster.id,
                gold: monster.gold,
                exp: expGrant,
                isMvp,
                partyBonusPct: sameParty ? Math.round((partyExpMult - 1) * 100) : 0,
                ...lootRoll,
              });
            }
          }
          monster.dmgByConn = Object.create(null);
        }
        return;
      }

      if (type === "create_party_dungeon") {
        const srv = room.serverId || "sukhothai";
        const instKey = `${srv}:inst_party_raid:${conn.partyId || conn.id}`;
        let instRoom = rooms.get(instKey);
        if (!instRoom) {
          instRoom = {
            name: `ดันเจี้ยนปาร์ตี้ #${instKey.slice(-6)}`,
            serverId: srv,
            mapId: "party_raid",
            channelId: "instance",
            isInstance: true,
            leaderName: conn.name,
            players: new Map(),
            monsters: createRoomMonsters("party_raid"),
          };
          rooms.set(instKey, instRoom);
        }
        const partyIds = conn.partyId && parties.get(conn.partyId) ? [...parties.get(conn.partyId)] : [conn.id];
        for (const pid of partyIds) {
          const mConn = room.players.get(pid) || (pid === conn.id ? conn : null);
          if (mConn) movePlayerToRoom(mConn, instRoom, 0, 22);
        }
        conn.send({ type: "party_dungeon_created", instanceId: instKey, room: instRoom.name, mapId: "party_raid" });
        return;
      }

      if (type === "list_party_dungeons") {
        const list = [];
        for (const [k, r] of rooms.entries()) {
          if (!r.isInstance || r.serverId !== room.serverId) continue;
          list.push({
            instanceId: k,
            room: r.name,
            leaderName: r.leaderName || "หัวหน้าปาร์ตี้",
            players: r.players.size,
            maxPlayers: 4,
          });
        }
        conn.send({ type: "party_dungeons_list", dungeons: list });
        return;
      }

      if (type === "join_party_dungeon") {
        const instKey = String(msg.instanceId || "");
        const instRoom = rooms.get(instKey);
        if (!instRoom || !instRoom.isInstance) {
          conn.send({ type: "error", code: "dungeon_not_found", message: "ไม่พบห้องดันเจี้ยนส่วนตัว" });
          return;
        }
        if (instRoom.players.size >= 4) {
          conn.send({ type: "error", code: "dungeon_full", message: "ห้องดันเจี้ยนเต็มแล้ว (สูงสุด 4 คน)" });
          return;
        }
        movePlayerToRoom(conn, instRoom, 0, 22);
        return;
      }

      if (type === "siege_capture") {
        if (room.mapId !== "ayothaya_citadel") return;
        const gName = sanitizeText(msg.guildName || conn.guildName, 24);
        if (!gName) return;
        if (now - conn.lastSiegePulseAt < 900) return;
        const distThrone = Math.hypot(conn.x - 0, conn.z - -18);
        if (distThrone > 12) return;
        conn.lastSiegePulseAt = now;
        if (guildSiege.capturingGuild && guildSiege.capturingGuild !== gName) {
          guildSiege.captureProgress = Math.max(0, guildSiege.captureProgress - 20);
          if (guildSiege.captureProgress === 0) guildSiege.capturingGuild = gName;
        } else {
          guildSiege.capturingGuild = gName;
          guildSiege.captureProgress = Math.min(100, guildSiege.captureProgress + 20);
        }
        if (guildSiege.captureProgress >= 100) {
          guildSiege.holderGuild = gName;
          guildSiege.captureProgress = 0;
          guildSiege.scores[gName] = (guildSiege.scores[gName] || 0) + 1;
          broadcastAllRooms({
            type: "marquee",
            text: `🏰 สำนัก [${gName}] ยึดบัลลังก์ปราสาทอโยธยาสำเร็จ! (คะแนนสะสม ${guildSiege.scores[gName]})`,
          });
        }
        broadcastAllRooms({ type: "siege_state", siege: getSiegeState() });
        return;
      }

      if (type === "warp") {
        const targetMapId = String(msg.targetMapId || "");
        const mode = String(msg.mode || "portal");
        const moveConnToRoom = (nextRoom, nx, nz) => {
          if (conn.duelOpponentId) {
            const opp = room.players.get(conn.duelOpponentId);
            if (opp) {
              opp.duelOpponentId = "";
              opp.send({
                type: "duel_end",
                winnerId: opp.id,
                winnerName: opp.name,
                loserId: conn.id,
                loserName: conn.name,
                reason: "warp",
              });
            }
            conn.duelOpponentId = "";
          }
          room.players.delete(conn.id);
          broadcastRoom(room, { type: "leave", id: conn.id });
          const rDist = Math.hypot(nx, nz);
          if (rDist > WORLD_RADIUS_CAP && rDist > 0.001) {
            nx = (nx / rDist) * WORLD_RADIUS_CAP;
            nz = (nz / rDist) * WORLD_RADIUS_CAP;
          }
          conn.x = nx;
          conn.z = nz;
          conn.room = nextRoom;
          nextRoom.players.set(conn.id, conn);
          broadcastRoom(nextRoom, { type: "join", player: serializePlayer(conn) }, conn.id);
          const nextPlayers = [];
          for (const p of nextRoom.players.values()) nextPlayers.push(serializePlayer(p));
          const nextMonsters = nextRoom.monsters.map(serializeMonster);
          conn.send({
            type: "warped",
            mapId: nextRoom.mapId,
            room: nextRoom.name,
            x: conn.x,
            z: conn.z,
            players: nextPlayers,
            monsters: nextMonsters,
          });
        };

        if (mode === "town_scroll") {
          if (now - conn.lastTownScrollAt < 60_000) {
            conn.send({ type: "error", code: "warp_cooldown", message: "ใบวาร์ปกลับเมืองติดคูลดาวน์ 60 วินาที" });
            return;
          }
          conn.lastTownScrollAt = now;
          const townRoom = ensureRoomFor(room.serverId, "ban_sila_town", room.channelId);
          moveConnToRoom(townRoom, 0, 2.5);
          return;
        }

        if (mode === "fast_travel" && Object.prototype.hasOwnProperty.call(MAP_MONSTER_SPAWNS, targetMapId)) {
          const nextRoom = ensureRoomFor(room.serverId, targetMapId, room.channelId);
          const sx = Number.isFinite(Number(msg.x)) ? Number(msg.x) : 0;
          const sz = Number.isFinite(Number(msg.z)) ? Number(msg.z) : 2.5;
          moveConnToRoom(nextRoom, sx, sz);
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
        moveConnToRoom(nextRoom, matched.sx, matched.sz);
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
        if (type === "stall_close") {
          conn.stallTitle = "";
          conn.stallItems = [];
        } else {
          conn.stallTitle = sanitizeText(msg.title || "ร้านค้าจอมยุทธ์", 32);
          const rawItems = Array.isArray(msg.items) ? msg.items.slice(0, 8) : [];
          conn.stallItems = rawItems
            .map((it, idx) => ({
              id: sanitizeText(it?.id || `si_${idx}`, 48),
              templateId: sanitizeText(it?.templateId || "", 48),
              nameTh: sanitizeText(it?.nameTh || "ไอเทมตั้งแผง", 48),
              slot: sanitizeText(it?.slot || "weapon", 20),
              rarity: sanitizeText(it?.rarity || "common", 20),
              enhanceLevel: Math.max(0, Math.min(15, Math.trunc(Number(it?.enhanceLevel || 0)))),
              atkBonus: Math.max(0, Math.trunc(Number(it?.atkBonus || 0))),
              defBonus: Math.max(0, Math.trunc(Number(it?.defBonus || 0))),
              hpBonus: Math.max(0, Math.trunc(Number(it?.hpBonus || 0))),
              priceGold: Math.max(10, Math.min(50_000_000, Math.trunc(Number(it?.priceGold || 100)))),
            }))
            .filter((it) => it.id && it.nameTh);
        }
        broadcastRoom(room, {
          type: "stall_update",
          id: conn.id,
          name: conn.name,
          stallTitle: conn.stallTitle,
          stallItemsCount: Array.isArray(conn.stallItems) ? conn.stallItems.length : 0,
        });
        return;
      }

      if (type === "stall_inspect") {
        const target = room.players.get(String(msg.targetId || ""));
        if (!target || !target.stallTitle) {
          conn.send({ type: "error", code: "stall_not_found", message: "ไม่พบแผงลอยที่เปิดอยู่" });
          return;
        }
        conn.send({
          type: "stall_contents",
          ownerId: target.id,
          ownerName: target.name,
          stallTitle: target.stallTitle,
          items: Array.isArray(target.stallItems) ? target.stallItems : [],
        });
        return;
      }

      if (type === "stall_buy") {
        const target = room.players.get(String(msg.targetId || ""));
        if (!target || target.id === conn.id || !target.stallTitle || !Array.isArray(target.stallItems)) {
          conn.send({ type: "error", code: "stall_unavailable", message: "แผงลอยปิดอยู่หรือไม่สามารถซื้อได้" });
          return;
        }
        const itemId = String(msg.itemId || "");
        const idx = target.stallItems.findIndex((it) => it.id === itemId);
        if (idx === -1) {
          conn.send({ type: "error", code: "stall_item_sold", message: "สินค้าถูกซื้อไปแล้ว" });
          return;
        }
        const [soldItem] = target.stallItems.splice(idx, 1);
        target.send({
          type: "stall_sold",
          itemId: soldItem.id,
          itemName: soldItem.nameTh,
          buyerName: conn.name,
          priceGold: soldItem.priceGold,
        });
        conn.send({
          type: "stall_bought",
          ownerId: target.id,
          ownerName: target.name,
          item: soldItem,
        });
        broadcastRoom(room, {
          type: "stall_update",
          id: target.id,
          name: target.name,
          stallTitle: target.stallTitle,
          stallItemsCount: target.stallItems.length,
        });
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
        const partyId = leader.partyId || `party_${nextPartySeq++}`;
        leader.partyId = partyId;
        leaveCurrentParty(conn);
        conn.partyId = partyId;
        let pSet = parties.get(partyId);
        if (!pSet) {
          pSet = new Set();
          parties.set(partyId, pSet);
        }
        pSet.add(leader.id);
        pSet.add(conn.id);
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
        leaveCurrentParty(conn);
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
        return;
      }

      if (type === "profile_sync") {
        if (VALID_FACTIONS.has(msg.faction)) conn.faction = msg.faction;
        if (Number.isFinite(Number(msg.level))) {
          conn.level = Math.max(1, Math.min(120, Math.round(Number(msg.level))));
        }
        if (Number.isFinite(Number(msg.maxHp))) {
          conn.maxHp = Math.max(50, Math.min(50000, Math.round(Number(msg.maxHp))));
        }
        if (Number.isFinite(Number(msg.hp))) {
          conn.hp = Math.max(1, Math.min(conn.maxHp, Math.round(Number(msg.hp))));
        }
        if (typeof msg.petId === "string") conn.petId = sanitizeText(msg.petId, 28);
        if (typeof msg.petSummoned === "boolean") conn.petSummoned = msg.petSummoned;
        if (typeof msg.mountId === "string") conn.mountId = sanitizeText(msg.mountId, 28);
        if (typeof msg.mounted === "boolean") conn.mounted = msg.mounted;
        return;
      }

      if (type === "duel_request") {
        const target = room.players.get(String(msg.targetId || ""));
        if (!target || target === conn) return;
        if (conn.duelOpponentId || target.duelOpponentId) {
          conn.send({ type: "chat", from: "ระบบประลอง", text: "ผู้เล่นกำลังประลองอยู่กับผู้อื่น" });
          return;
        }
        target.send({
          type: "duel_invite",
          fromId: conn.id,
          fromName: conn.name,
          fromLevel: conn.level,
          fromClass: conn.classId,
        });
        return;
      }

      if (type === "duel_respond") {
        const fromConn = room.players.get(String(msg.fromId || ""));
        const accept = Boolean(msg.accept);
        if (!fromConn || fromConn === conn) return;
        if (!accept) {
          fromConn.send({
            type: "duel_end",
            winnerId: "",
            winnerName: "",
            loserId: "",
            loserName: "",
            reason: "declined",
            byName: conn.name,
          });
          return;
        }
        if (conn.duelOpponentId || fromConn.duelOpponentId) return;
        conn.duelOpponentId = fromConn.id;
        fromConn.duelOpponentId = conn.id;
        conn.hp = conn.maxHp;
        fromConn.hp = fromConn.maxHp;
        const startPayload = {
          type: "duel_start",
          aId: fromConn.id,
          aName: fromConn.name,
          bId: conn.id,
          bName: conn.name,
        };
        fromConn.send(startPayload);
        conn.send(startPayload);
        broadcastRoom(room, {
          type: "chat",
          from: "ลานประลอง",
          text: `⚔ ${fromConn.name} เปิดศึกประลอง 1v1 กับ ${conn.name}!`,
        });
        return;
      }

      if (type === "pvp_hit") {
        if (now - conn.lastPvpHitAt < 120) return;
        conn.lastPvpHitAt = now;
        const target = room.players.get(String(msg.targetId || ""));
        if (!target || target === conn) return;
        if (
          isPosInSafeZone(room.mapId, conn.x, conn.z) ||
          isPosInSafeZone(room.mapId, target.x, target.z)
        ) {
          return;
        }
        const isDuel = conn.duelOpponentId === target.id && target.duelOpponentId === conn.id;
        const isFactionWar =
          room.mapId === "faction_warground" &&
          conn.faction !== "neutral" &&
          target.faction !== "neutral" &&
          conn.faction !== target.faction;
        if (!isDuel && !isFactionWar) return;

        const dist = Math.hypot(conn.x - target.x, conn.z - target.z);
        if (dist > HIT_RANGE_CAP + 2) return;

        const dmg = Math.max(1, Math.min(HIT_DAMAGE_CAP, Math.round(Number(msg.dmg) || 0)));
        target.hp = Math.max(0, target.hp - dmg);
        broadcastRoom(room, {
          type: "pvp_damage",
          attackerId: conn.id,
          attackerName: conn.name,
          targetId: target.id,
          targetName: target.name,
          dmg,
          hp: target.hp,
          maxHp: target.maxHp,
          isCrit: Boolean(msg.isCrit),
        });

        if (target.hp <= 0) {
          if (isDuel) {
            conn.duelOpponentId = "";
            target.duelOpponentId = "";
            conn.hp = conn.maxHp;
            target.hp = target.maxHp;
            broadcastRoom(room, {
              type: "duel_end",
              winnerId: conn.id,
              winnerName: conn.name,
              loserId: target.id,
              loserName: target.name,
              reason: "ko",
            });
            broadcastRoom(room, {
              type: "chat",
              from: "ลานประลอง",
              text: `🏆 ${conn.name} เอาชนะ ${target.name} ในศึกประลอง 1v1!`,
            });
          } else {
            factionWarScore[conn.faction] = (factionWarScore[conn.faction] || 0) + 1;
            target.hp = target.maxHp;
            broadcastRoom(room, {
              type: "pvp_kill",
              killerId: conn.id,
              killerName: conn.name,
              killerFaction: conn.faction,
              victimId: target.id,
              victimName: target.name,
              factionWarScore: { ...factionWarScore },
            });
            broadcastAllRooms({
              type: "faction_war_score",
              factionWarScore: { ...factionWarScore },
            });
          }
        }
      }
    },

    stop() {
      clearInterval(interval);
    },

    getSiegeState,
  };
}
