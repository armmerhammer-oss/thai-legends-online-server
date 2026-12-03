import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createPgLitePool } from "./pg_lite.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, "schema.sql");

export const ENHANCE_TABLE = [
  { targetLevel: 1, goldCost: 200, stonesCost: 1, matsCost: 1, successRate: 1.0, breakRisk: false, downgradeOnSave: false, antiBreakNeeded: 0 },
  { targetLevel: 2, goldCost: 450, stonesCost: 1, matsCost: 1, successRate: 1.0, breakRisk: false, downgradeOnSave: false, antiBreakNeeded: 0 },
  { targetLevel: 3, goldCost: 900, stonesCost: 2, matsCost: 2, successRate: 1.0, breakRisk: false, downgradeOnSave: false, antiBreakNeeded: 0 },
  { targetLevel: 4, goldCost: 1800, stonesCost: 2, matsCost: 3, successRate: 0.8, breakRisk: false, downgradeOnSave: false, antiBreakNeeded: 0 },
  { targetLevel: 5, goldCost: 3600, stonesCost: 3, matsCost: 4, successRate: 0.65, breakRisk: false, downgradeOnSave: true, antiBreakNeeded: 0 },
  { targetLevel: 6, goldCost: 7500, stonesCost: 4, matsCost: 6, successRate: 0.5, breakRisk: true, downgradeOnSave: true, antiBreakNeeded: 1 },
  { targetLevel: 7, goldCost: 15000, stonesCost: 5, matsCost: 8, successRate: 0.4, breakRisk: true, downgradeOnSave: true, antiBreakNeeded: 1 },
  { targetLevel: 8, goldCost: 30000, stonesCost: 6, matsCost: 12, successRate: 0.3, breakRisk: true, downgradeOnSave: true, antiBreakNeeded: 1 },
  { targetLevel: 9, goldCost: 60000, stonesCost: 8, matsCost: 16, successRate: 0.22, breakRisk: true, downgradeOnSave: true, antiBreakNeeded: 2 },
  { targetLevel: 10, goldCost: 120000, stonesCost: 10, matsCost: 22, successRate: 0.15, breakRisk: true, downgradeOnSave: true, antiBreakNeeded: 2 },
  { targetLevel: 11, goldCost: 240000, stonesCost: 12, matsCost: 30, successRate: 0.1, breakRisk: true, downgradeOnSave: true, antiBreakNeeded: 3 },
  { targetLevel: 12, goldCost: 450000, stonesCost: 15, matsCost: 40, successRate: 0.06, breakRisk: true, downgradeOnSave: true, antiBreakNeeded: 3 },
];

export const SERVER_ITEM_CATALOG = {
  wpn_nampu_blade: { templateId: "wpn_nampu_blade", nameTh: "ดาบเหล็กน้ำพี้ชั้นดี", slot: "weapon", rarity: "rare", atkBonus: 14, defBonus: 0, hpBonus: 20, mpBonus: 0, critBonus: 0.04, moveBonus: 0, minLevel: 1, price: 180 },
  wpn_hanuman_fist: { templateId: "wpn_hanuman_fist", nameTh: "สนับมือหนุมานวายุบุตร", slot: "weapon", rarity: "epic", atkBonus: 28, defBonus: 2, hpBonus: 65, mpBonus: 20, critBonus: 0.08, moveBonus: 0.04, minLevel: 15, price: 640 },
  wpn_indra_legend: { templateId: "wpn_indra_legend", nameTh: "ศัสตราเทพอินทรา (ตำนาน)", slot: "weapon", rarity: "legendary", atkBonus: 48, defBonus: 6, hpBonus: 140, mpBonus: 60, critBonus: 0.12, moveBonus: 0.06, minLevel: 20, price: 1600 },
  off_wooden_buckler: { templateId: "off_wooden_buckler", nameTh: "เขนไม้สักบ้านศิลา", slot: "offhand", rarity: "common", atkBonus: 2, defBonus: 5, hpBonus: 28, mpBonus: 0, critBonus: 0, moveBonus: 0, minLevel: 1, price: 90 },
  off_buffalo_aegis: { templateId: "off_buffalo_aegis", nameTh: "เขนเหล็กมหิงสาอสูร", slot: "offhand", rarity: "epic", atkBonus: 10, defBonus: 22, hpBonus: 160, mpBonus: 25, critBonus: 0.03, moveBonus: 0, minLevel: 26, price: 920 },
  helm_bamboo_band: { templateId: "helm_bamboo_band", nameTh: "ผ้าคาดศีรษะนักรบไผ่", slot: "helmet", rarity: "common", atkBonus: 2, defBonus: 4, hpBonus: 32, mpBonus: 10, critBonus: 0.01, moveBonus: 0, minLevel: 1, price: 85 },
  helm_yaksha_crown: { templateId: "helm_yaksha_crown", nameTh: "ชฎาอสูรทศกัณฐ์ (ตำนาน)", slot: "helmet", rarity: "legendary", atkBonus: 18, defBonus: 32, hpBonus: 280, mpBonus: 80, critBonus: 0.06, moveBonus: 0.03, minLevel: 34, price: 1850 },
  arm_lacquer_mail: { templateId: "arm_lacquer_mail", nameTh: "เกราะหนังลงรักบ้านศิลา", slot: "armor", rarity: "rare", atkBonus: 0, defBonus: 12, hpBonus: 110, mpBonus: 20, critBonus: 0, moveBonus: 0, minLevel: 1, price: 170 },
  arm_naga_scale: { templateId: "arm_naga_scale", nameTh: "เสื้อเกราะเกล็ดพญานาค", slot: "armor", rarity: "epic", atkBonus: 4, defBonus: 24, hpBonus: 240, mpBonus: 40, critBonus: 0.02, moveBonus: 0, minLevel: 16, price: 620 },
  tal_kaoyod_gold: { templateId: "tal_kaoyod_gold", nameTh: "ตะกรุดเก้ายอดทองคำ", slot: "talisman", rarity: "rare", atkBonus: 8, defBonus: 5, hpBonus: 45, mpBonus: 45, critBonus: 0.05, moveBonus: 0, minLevel: 1, price: 210 },
  tal_brahma_relic: { templateId: "tal_brahma_relic", nameTh: "เครื่องรางพรหมสี่หน้า", slot: "talisman", rarity: "legendary", atkBonus: 22, defBonus: 14, hpBonus: 160, mpBonus: 110, critBonus: 0.09, moveBonus: 0.04, minLevel: 24, price: 1480 },
  boot_wind_cloth: { templateId: "boot_wind_cloth", nameTh: "รองเท้าผ้าหุ้มแข้งวายุ", slot: "boots", rarity: "rare", atkBonus: 2, defBonus: 4, hpBonus: 25, mpBonus: 15, critBonus: 0.02, moveBonus: 0.07, minLevel: 1, price: 160 },
  boot_garuda_wing: { templateId: "boot_garuda_wing", nameTh: "รองเท้าปีกพญาครุฑ", slot: "boots", rarity: "epic", atkBonus: 8, defBonus: 10, hpBonus: 70, mpBonus: 30, critBonus: 0.04, moveBonus: 0.14, minLevel: 18, price: 590 },
  ring_silver_naga: { templateId: "ring_silver_naga", nameTh: "แหวนเกล็ดนาคราช", slot: "ring", rarity: "rare", atkBonus: 9, defBonus: 4, hpBonus: 40, mpBonus: 35, critBonus: 0.05, moveBonus: 0.02, minLevel: 12, price: 340 },
  ring_siam_sovereign: { templateId: "ring_siam_sovereign", nameTh: "ธำมรงค์จักรพรรดิหิมพานต์ (ตำนาน)", slot: "ring", rarity: "legendary", atkBonus: 26, defBonus: 10, hpBonus: 110, mpBonus: 70, critBonus: 0.1, moveBonus: 0.04, minLevel: 32, price: 1650 },
};

export const SERVER_CRAFT_RECIPES = {
  smelt_iron_ingot: { id: "smelt_iron_ingot", goldCost: 120, ingredients: { iron_ore: 3 }, output: { kind: "material", id: "iron_ingot", qty: 1 } },
  mill_teak_plank: { id: "mill_teak_plank", goldCost: 120, ingredients: { teak_log: 3 }, output: { kind: "material", id: "teak_plank", qty: 1 } },
  cook_snakehead_curry: { id: "cook_snakehead_curry", goldCost: 180, ingredients: { gold_snakehead_fish: 2, himmapan_herb: 1 }, output: { kind: "buff", name: "food_curry" } },
  cook_night_eel_tomyum: { id: "cook_night_eel_tomyum", goldCost: 450, ingredients: { night_mystic_eel: 2, himmapan_herb: 2 }, output: { kind: "buff", name: "food_night_eel" } },
  brew_herb_oil: { id: "brew_herb_oil", goldCost: 250, ingredients: { himmapan_herb: 3 }, output: { kind: "buff", name: "herb_oil" } },
  pity_buffalo_aegis: { id: "pity_buffalo_aegis", goldCost: 35000, ingredients: { buffalo_horn_shard: 40, iron_ingot: 30 }, output: { kind: "equipment", templateId: "off_buffalo_aegis", gradeColor: 3 } },
  pity_overlord_weapon: { id: "pity_overlord_weapon", goldCost: 120000, ingredients: { overlord_crown_shard: 60, iron_ingot: 50, teak_plank: 40 }, output: { kind: "equipment", templateId: "wpn_indra_legend", gradeColor: 4 } },
};

export const SERVER_NPC_SHOP = {
  ya_hom_red: { price: 35, field: "hpPotions", amount: 1 },
  ya_hom_mid: { price: 95, field: "hpPotions", amount: 3 },
  ya_hom_large: { price: 260, field: "hpPotions", amount: 9 },
  nam_mon_blue: { price: 30, field: "mpPotions", amount: 1 },
  nam_mon_mid: { price: 85, field: "mpPotions", amount: 3 },
  nam_mon_large: { price: 230, field: "mpPotions", amount: 9 },
  brahmin_temple_buff: { price: 650, field: "brahminBuffSec", amount: 1800 },
  revive_talisman_scroll: { price: 1200, field: "reviveTalismans", amount: 1 },
  scroll_luck: { price: 950, field: "akomPoints", amount: 1 },
  enhance_stone_ruby: { price: 450, field: "enhanceStones", amount: 1 },
  world_megaphone_horn: { price: 1500, field: "worldMegaphones", amount: 1 },
  reset_build_scroll: { price: 25000, field: "resetBuildScrolls", amount: 1 },
};

export const HIGH_CLASS_TITLES = {
  muaythai: { order: "พระยาหนุมานราช (สุริยัน)", chaos: "พญาครุฑอสุรา (จันทรา)" },
  swordsman: { order: "ขุนพลพระรามทรงศร (สุริยัน)", chaos: "จอมดาบอินทรชิตมาร (จันทรา)" },
  archer: { order: "ศรเทพสุริโยทัย (สุริยัน)", chaos: "เกาทัณฑ์เงาจันทรา (จันทรา)" },
  mage: { order: "มหาครูเวทสยาม (สุริยัน)", chaos: "เจ้าแห่งมนต์ดำหิมพานต์ (จันทรา)" },
  brahmin: { order: "สมเด็จพระมุนีพรหม (สุริยัน)", chaos: "ปุโรหิตอสูรโลหิต (จันทรา)" },
};

export const SERVER_MATERIAL_PRICES = {
  monster_fang: 5,
  boar_hide: 6,
  bamboo_fur: 8,
  viper_scale: 12,
  wraith_cloth: 16,
  yaksha_tusk: 22,
  saming_claw: 28,
  naga_slime: 32,
  kinnaree_feather: 40,
  guardian_shard: 50,
  broken_relic_scrap: 18,
  yaksha_core: 12,
  iron_ore: 25,
  iron_ingot: 140,
  teak_log: 22,
  teak_plank: 130,
  gold_snakehead_fish: 32,
  night_mystic_eel: 95,
  himmapan_herb: 28,
  buffalo_horn_shard: 220,
  overlord_crown_shard: 380,
};

export const SERVER_JUNK_MAT_IDS = new Set([
  "monster_fang",
  "boar_hide",
  "bamboo_fur",
  "viper_scale",
  "wraith_cloth",
  "yaksha_tusk",
  "saming_claw",
  "naga_slime",
  "kinnaree_feather",
  "guardian_shard",
  "broken_relic_scrap",
]);

export function expToNextForLevel(lvl) {
  const n = Math.max(1, Number(lvl || 1));
  const base = 140 + (n - 1) * 95 + Math.pow(n - 1, 2.35) * 32;
  let midLateMult = 1.0;
  if (n > 15 && n <= 30) {
    midLateMult = 1.25 + (n - 15) * 0.025;
  } else if (n > 30) {
    midLateMult = 1.625 + (n - 30) * 0.04;
  }
  return Math.round(base * midLateMult);
}

function defaultState() {
  return {
    entitlements: Object.create(null),
    characters: Object.create(null),
    items: Object.create(null),
    stashGold: Object.create(null),
    listings: [],
    auctions: [],
    trades: Object.create(null),
    mailbox: [],
    codex: Object.create(null),
    eventClaims: Object.create(null),
    priceAlerts: [],
    ledger: [],
    idempotency: Object.create(null),
    guilds: Object.create(null),
  };
}

function atomicWriteJson(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function makeStarterItemsForChar(charId, accountKey, serverId, heroClass) {
  const wpnNames = {
    muaythai: "ผ้าพันหมัดศิษย์ใหม่",
    swordsman: "ดาบเหล็กฝึกหัด",
    archer: "คันธนูไม้ไผ่บ้านศิลา",
    mage: "คทาไผ่ลงยันต์",
    brahmin: "ไม้เท้าสังข์ศิษย์พราหมณ์",
  };
  return [
    {
      uid: `starter_wpn_${charId}`,
      ownerCharId: charId,
      ownerAccountKey: accountKey,
      serverId,
      templateId: `starter_${heroClass}`,
      nameTh: wpnNames[heroClass] || "อาวุธศิษย์ใหม่",
      slot: "weapon",
      rarity: "common",
      gradeColor: 1,
      enhanceLevel: 0,
      atkBonus: 5,
      defBonus: 0,
      hpBonus: 10,
      mpBonus: 10,
      critBonus: 0.01,
      moveBonus: 0,
      options: [],
      tradable: false,
      locked: false,
      minLevel: 1,
      price: 40,
      state: "equipped",
    },
    {
      uid: `starter_arm_${charId}`,
      ownerCharId: charId,
      ownerAccountKey: accountKey,
      serverId,
      templateId: "starter_tunic",
      nameTh: "เสื้อผ้าทอมือบ้านศิลา",
      slot: "armor",
      rarity: "common",
      gradeColor: 1,
      enhanceLevel: 0,
      atkBonus: 0,
      defBonus: 4,
      hpBonus: 35,
      mpBonus: 0,
      critBonus: 0,
      moveBonus: 0,
      options: [],
      tradable: false,
      locked: false,
      minLevel: 1,
      price: 35,
      state: "equipped",
    },
  ];
}

export function createEconomyStore({ dataDir, databaseUrl = "" } = {}) {
  const resolvedDir = path.resolve(dataDir || path.join(process.cwd(), "data"));
  const statePath = path.join(resolvedDir, "economy_state.json");
  let state = defaultState();

  try {
    if (fs.existsSync(statePath)) {
      const raw = JSON.parse(fs.readFileSync(statePath, "utf8"));
      if (raw && typeof raw === "object") {
        state = { ...defaultState(), ...raw };
      }
    }
  } catch (err) {
    console.error(`[economy-store] failed loading ${statePath}: ${err.message}`);
  }

  let pgPool = null;
  let pgReady = false;
  let pgInitPromise = null;
  if (databaseUrl) {
    pgInitPromise = (async () => {
      try {
        try {
          const pg = await import("pg");
          const Pool = pg.default?.Pool || pg.Pool;
          pgPool = new Pool({ connectionString: databaseUrl });
        } catch {
          pgPool = createPgLitePool(databaseUrl);
        }
        const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, "utf8");
        await pgPool.query(schemaSql);
        const snapRes = await pgPool.query(`SELECT value_json FROM kv_snapshots WHERE snap_key = 'economy_state'`);
        if (snapRes.rows?.[0]?.value_json && Object.keys(state.characters).length === 0) {
          state = { ...defaultState(), ...snapRes.rows[0].value_json };
        }
        pgReady = true;
      } catch (err) {
        console.warn(`[economy-store] Postgres init skipped/fallback: ${err.message}`);
        pgPool = null;
        pgReady = false;
      }
    })();
  }

  let txChain = Promise.resolve();

  function entKey(accountKey, serverId) {
    return `${accountKey}:${serverId}`;
  }

  function ensureEntInternal(accountKey, serverId) {
    const k = entKey(accountKey, serverId);
    if (!state.entitlements[k]) {
      state.entitlements[k] = {
        accountKey,
        serverId,
        diamonds: 0,
        vipExpiresAt: 0,
      };
    }
    return state.entitlements[k];
  }

  function isVipEnt(ent, now = Date.now()) {
    return Number(ent?.vipExpiresAt || 0) > now;
  }

  function ensureCharInternal(accountKey, serverId, charId, defaults = {}) {
    if (!state.characters[charId]) {
      const heroClass = String(defaults.heroClass || "muaythai").toLowerCase();
      state.characters[charId] = {
        charId,
        accountKey,
        serverId,
        slotIndex: Number(defaults.slotIndex || 0),
        displayName: String(defaults.displayName || "ผู้กล้าบ้านศิลา"),
        heroClass,
        classTier: 1,
        highClassId: "",
        faction: "neutral",
        level: Math.max(1, Math.trunc(Number(defaults.level || 1))),
        exp: 0,
        gold: 220,
        statPoints: 0,
        akomPoints: 3,
        allocatedStats: { str: 0, agi: 0, int: 0, vit: 0 },
        akomRanks: {},
        energy: 200,
        energyUpdatedAt: Date.now(),
        towerFloor: 1,
        mentorId: "",
        presets: { active: "farm", farm: {}, boss: {} },
        materials: { teak_plank: 1, iron_ingot: 1 },
        consumables: {
          hpPotions: 3,
          mpPotions: 2,
          enhanceStones: 2,
          optionStones: 0,
          gradeStones: 0,
          antiBreakTalismans: 0,
          optionLockScrolls: 0,
          reviveTalismans: 1,
          worldMegaphones: 0,
          resetBuildScrolls: 0,
        },
        buffs: { brahminUntil: 0, foodUntil: 0, oilUntil: 0 },
        activeMapId: "ban_sila_town",
      };
      for (const stItem of makeStarterItemsForChar(charId, accountKey, serverId, heroClass)) {
        state.items[stItem.uid] = stItem;
      }
    }
    return state.characters[charId];
  }

  function appendLedger({ idempotencyKey, serverId, accountKey, charId = "", reasonCode, deltaGold = 0, deltaDiamonds = 0, balanceAfterGold = 0, meta = {} }) {
    const entry = {
      id: state.ledger.length + 1,
      idempotencyKey: idempotencyKey || `auto_${crypto.randomBytes(8).toString("hex")}`,
      serverId,
      accountKey,
      charId,
      reasonCode,
      deltaGold: Math.trunc(deltaGold),
      deltaDiamonds: Math.trunc(deltaDiamonds),
      balanceAfterGold: Math.trunc(balanceAfterGold),
      meta,
      createdAt: new Date().toISOString(),
    };
    state.ledger.push(entry);
    if (state.ledger.length > 5000) {
      state.ledger = state.ledger.slice(-5000);
    }
    if (pgPool) {
      void pgPool
        .query(
          `INSERT INTO economy_ledger (idempotency_key, server_id, account_key, char_id, reason_code, delta_gold, delta_diamonds, balance_after_gold, meta_json)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (idempotency_key) DO NOTHING`,
          [entry.idempotencyKey, serverId, accountKey, charId, reasonCode, entry.deltaGold, entry.deltaDiamonds, entry.balanceAfterGold, JSON.stringify(meta)],
        )
        .catch(() => {});
    }
    return entry;
  }

  function flushDisk() {
    atomicWriteJson(statePath, state);
    if (pgPool) {
      void pgPool
        .query(
          `INSERT INTO kv_snapshots (snap_key, value_json, updated_at) VALUES ('economy_state', $1::jsonb, NOW())
           ON CONFLICT (snap_key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
          [JSON.stringify(state)],
        )
        .catch(() => {});
    }
  }

  /**
   * Serialized atomic transaction wrapper with snapshot rollback and idempotency support.
   */
  async function withTransaction(fn, { idempotencyKey = "" } = {}) {
    if (pgInitPromise) await pgInitPromise;
    let release;
    const prev = txChain;
    txChain = new Promise((r) => {
      release = r;
    });
    await prev;

    const cleanKey = String(idempotencyKey || "").trim();
    if (cleanKey && Object.prototype.hasOwnProperty.call(state.idempotency, cleanKey)) {
      release();
      return JSON.parse(JSON.stringify(state.idempotency[cleanKey]));
    }

    const backup = JSON.stringify(state);
    try {
      const result = await fn({
        state,
        ensureEnt: ensureEntInternal,
        ensureChar: ensureCharInternal,
        isVip: isVipEnt,
        appendLedger,
      });
      if (cleanKey && result && typeof result === "object") {
        state.idempotency[cleanKey] = result;
        const keys = Object.keys(state.idempotency);
        if (keys.length > 2000) {
          for (const k of keys.slice(0, keys.length - 1500)) {
            delete state.idempotency[k];
          }
        }
      }
      flushDisk();
      return result;
    } catch (err) {
      state = JSON.parse(backup);
      throw err;
    } finally {
      release();
    }
  }

  function createError(status, message, code = "economy_error") {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    return err;
  }

  return {
    withTransaction,
    createError,
    getStateRef: () => state,

    async getCharacterState({ accountKey, serverId = "sukhothai", charId, defaults }) {
      return withTransaction(({ ensureEnt, ensureChar, isVip }) => {
        const ent = ensureEnt(accountKey, serverId);
        const ch = ensureChar(accountKey, serverId, charId, defaults);
        const items = Object.values(state.items).filter(
          (i) => i.ownerCharId === ch.charId && i.state !== "destroyed" && i.state !== "sold",
        );
        return {
          ok: true,
          character: ch,
          entitlement: { diamonds: ent.diamonds, isVip: isVip(ent), vipExpiresAt: ent.vipExpiresAt },
          items,
        };
      });
    },

    async grantCurrency({ accountKey, serverId = "sukhothai", charId, deltaGold = 0, deltaDiamonds = 0, reasonCode = "gm_grant", idempotencyKey }) {
      return withTransaction(
        ({ ensureEnt, ensureChar, appendLedger }) => {
          const ent = ensureEnt(accountKey, serverId);
          const ch = charId ? ensureChar(accountKey, serverId, charId) : null;
          if (deltaDiamonds) {
            if (ent.diamonds + deltaDiamonds < 0) throw createError(400, "เพชรไม่เพียงพอ");
            ent.diamonds += Math.trunc(deltaDiamonds);
          }
          if (ch && deltaGold) {
            if (ch.gold + deltaGold < 0) throw createError(400, "ทองไม่เพียงพอ");
            ch.gold += Math.trunc(deltaGold);
          }
          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: ch?.charId || "",
            reasonCode,
            deltaGold,
            deltaDiamonds,
            balanceAfterGold: ch?.gold || 0,
          });
          return { ok: true, gold: ch?.gold || 0, diamonds: ent.diamonds };
        },
        { idempotencyKey },
      );
    },

    async spawnItem({ accountKey, serverId = "sukhothai", charId, templateId, enhanceLevel = 0, gradeColor = 2, tradable = true, stateName = "bag" }) {
      return withTransaction(({ ensureChar }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const tpl = SERVER_ITEM_CATALOG[templateId];
        if (!tpl) throw createError(400, `Unknown item template: ${templateId}`);
        const uid = `it_${crypto.randomBytes(6).toString("hex")}`;
        const item = {
          uid,
          ownerCharId: ch.charId,
          ownerAccountKey: accountKey,
          serverId,
          ...tpl,
          gradeColor: Math.max(1, Math.min(4, Math.trunc(gradeColor))),
          enhanceLevel: Math.max(0, Math.min(12, Math.trunc(enhanceLevel))),
          options: [],
          tradable: Boolean(tradable),
          locked: false,
          state: stateName,
        };
        state.items[uid] = item;
        return { ok: true, item };
      });
    },

    async gatherLifeSkill({ accountKey, serverId = "sukhothai", charId, skillId, isNightTime = false }) {
      return withTransaction(({ ensureEnt, ensureChar }) => {
        const ent = ensureEnt(accountKey, serverId);
        const ch = ensureChar(accountKey, serverId, charId);
        const maxEnergy = isVipEnt(ent) ? 300 : 200;
        const regen = Math.floor(Math.max(0, Date.now() - Number(ch.energyUpdatedAt || 0)) / (3 * 60_000));
        if (regen > 0) {
          ch.energy = Math.min(maxEnergy, ch.energy + regen);
          ch.energyUpdatedAt = Date.now();
        }
        if (ch.energy < 5) {
          throw createError(400, "ปราณชีวิตหมด (Energy < 5)");
        }
        ch.energy -= 5;
        const gained = {};
        if (skillId === "woodcutting") gained.teak_log = 2;
        else if (skillId === "mining") gained.iron_ore = 2;
        else if (skillId === "fishing") {
          gained.gold_snakehead_fish = 1;
          if (isNightTime) gained.night_mystic_eel = 1;
        } else if (skillId === "herbalism") {
          gained.himmapan_herb = 2;
        } else {
          throw createError(400, "อาชีพเสริมไม่ถูกต้อง");
        }
        for (const [k, q] of Object.entries(gained)) {
          ch.materials[k] = (ch.materials[k] || 0) + q;
        }
        let bonusStones = 0;
        if (skillId === "mining" && Math.random() < 0.08) {
          ch.consumables.enhanceStones = Number(ch.consumables.enhanceStones || 0) + 1;
          bonusStones = 1;
        }
        return { ok: true, energy: ch.energy, maxEnergy, gained, bonusStones, materials: ch.materials, consumables: ch.consumables, gold: ch.gold };
      });
    },

    async craftRecipe({ accountKey, serverId = "sukhothai", charId, recipeId, idempotencyKey }) {
      return withTransaction(
        ({ ensureChar, appendLedger }) => {
          const ch = ensureChar(accountKey, serverId, charId);
          const recipe = SERVER_CRAFT_RECIPES[recipeId];
          if (!recipe) throw createError(404, "ไม่พบสูตรคราฟต์");
          if (ch.gold < recipe.goldCost) throw createError(400, "ทองไม่เพียงพอ");
          for (const [matId, qty] of Object.entries(recipe.ingredients)) {
            if ((ch.materials[matId] || 0) < qty) {
              throw createError(400, `วัตถุดิบไม่พอ: ${matId}`);
            }
          }
          ch.gold -= recipe.goldCost;
          for (const [matId, qty] of Object.entries(recipe.ingredients)) {
            ch.materials[matId] -= qty;
          }
          let craftedItem = null;
          if (recipe.output.kind === "material") {
            ch.materials[recipe.output.id] = (ch.materials[recipe.output.id] || 0) + recipe.output.qty;
          } else if (recipe.output.kind === "buff") {
            if (recipe.output.name === "herb_oil") ch.buffs.oilUntil = Date.now() + 1800_000;
            else ch.buffs.foodUntil = Date.now() + 1800_000;
          } else if (recipe.output.kind === "equipment") {
            const tpl = SERVER_ITEM_CATALOG[recipe.output.templateId];
            const uid = `it_${crypto.randomBytes(6).toString("hex")}`;
            craftedItem = {
              uid,
              ownerCharId: ch.charId,
              ownerAccountKey: accountKey,
              serverId,
              ...tpl,
              gradeColor: recipe.output.gradeColor,
              enhanceLevel: 0,
              options: [],
              tradable: true,
              locked: false,
              state: "bag",
            };
            state.items[uid] = craftedItem;
          }
          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: ch.charId,
            reasonCode: `craft_${recipeId}`,
            deltaGold: -recipe.goldCost,
            balanceAfterGold: ch.gold,
          });
          return { ok: true, gold: ch.gold, materials: ch.materials, craftedItem };
        },
        { idempotencyKey },
      );
    },

    async enhanceItem({ accountKey, serverId = "sukhothai", charId, itemUid, useAntiBreak = false, idempotencyKey, rng = Math.random }) {
      return withTransaction(
        ({ ensureChar, appendLedger }) => {
          const ch = ensureChar(accountKey, serverId, charId);
          const item = state.items[itemUid];
          if (!item || item.ownerCharId !== ch.charId || (item.state !== "bag" && item.state !== "equipped")) {
            throw createError(404, "ไม่พบไอเทมที่ต้องการตีบวก");
          }
          if (item.enhanceLevel >= 12) throw createError(400, "ตีบวกถึงขั้นสูงสุด +12 แล้ว");
          const spec = ENHANCE_TABLE[item.enhanceLevel];
          const matId = item.slot === "weapon" || item.slot === "talisman" || item.slot === "boots" ? "teak_plank" : "iron_ingot";
          if (ch.gold < spec.goldCost) throw createError(400, "ทองไม่พอ");
          if ((ch.consumables.enhanceStones || 0) < spec.stonesCost) throw createError(400, "หินเหล็กไหลไม่พอ");
          if ((ch.materials[matId] || 0) < spec.matsCost) throw createError(400, `ขาดวัสดุ ${matId}`);
          if (spec.breakRisk && useAntiBreak && (ch.consumables.antiBreakTalismans || 0) < spec.antiBreakNeeded) {
            throw createError(400, "ยันต์กันแตกไม่เพียงพอ");
          }

          ch.gold -= spec.goldCost;
          ch.consumables.enhanceStones -= spec.stonesCost;
          ch.materials[matId] -= spec.matsCost;

          let outcome = "fail";
          if (rng() <= spec.successRate) {
            item.enhanceLevel += 1;
            outcome = "success";
          } else if (spec.breakRisk) {
            if (useAntiBreak) {
              ch.consumables.antiBreakTalismans -= spec.antiBreakNeeded;
              outcome = "anti_break";
            } else {
              item.state = "destroyed";
              outcome = "broken";
            }
          } else if (spec.downgradeOnSave && item.enhanceLevel > 0) {
            item.enhanceLevel -= 1;
          }

          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: ch.charId,
            reasonCode: `enhance_${spec.targetLevel}_${outcome}`,
            deltaGold: -spec.goldCost,
            balanceAfterGold: ch.gold,
            meta: { itemUid, outcome },
          });
          return { ok: true, outcome, item, gold: ch.gold, consumables: ch.consumables, materials: ch.materials };
        },
        { idempotencyKey },
      );
    },

    async polishGrade({ accountKey, serverId = "sukhothai", charId, itemUid, idempotencyKey, rng = Math.random }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const item = state.items[itemUid];
        if (!item || item.ownerCharId !== ch.charId || item.state === "destroyed") throw createError(404, "ไม่พบไอเทม");
        if (item.gradeColor >= 4) throw createError(400, "เกรดสีถึงขั้นสูงสุดแล้ว");
        if ((ch.consumables.gradeStones || 0) < 1 || ch.gold < 2500) throw createError(400, "ต้องใช้หินขัดเกรด 1 + 2,500G");
        ch.consumables.gradeStones -= 1;
        ch.gold -= 2500;
        const success = rng() <= 0.45;
        if (success) item.gradeColor += 1;
        appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "polish_grade", deltaGold: -2500, balanceAfterGold: ch.gold });
        return { ok: true, success, item, gold: ch.gold };
      }, { idempotencyKey });
    },

    async rerollOptions({ accountKey, serverId = "sukhothai", charId, itemUid, lockIndex = -1, idempotencyKey, rng = Math.random }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const item = state.items[itemUid];
        if (!item || item.ownerCharId !== ch.charId || item.state === "destroyed") throw createError(404, "ไม่พบไอเทม");
        if ((ch.consumables.optionStones || 0) < 1 || ch.gold < 3500) throw createError(400, "ต้องใช้หินออฟยันต์ 1 + 3,500G");
        if (lockIndex >= 0) {
          if ((ch.consumables.optionLockScrolls || 0) < 1) throw createError(400, "ไม่มีใบล็อกออฟชั่น");
          ch.consumables.optionLockScrolls -= 1;
        }
        ch.consumables.optionStones -= 1;
        ch.gold -= 3500;
        const pool = [
          { stat: "atk", labelTh: "พลังโจมตี", value: 4 + Math.floor(rng() * 12) },
          { stat: "def", labelTh: "พลังป้องกัน", value: 3 + Math.floor(rng() * 10) },
          { stat: "hp", labelTh: "พลังชีวิต", value: 30 + Math.floor(rng() * 80) },
          { stat: "crit", labelTh: "อัตราคริติคอล", value: Number((0.02 + rng() * 0.05).toFixed(3)) },
        ];
        const prev = Array.isArray(item.options) ? item.options : [];
        const next = [pool[Math.floor(rng() * pool.length)], pool[Math.floor(rng() * pool.length)]];
        if (lockIndex >= 0 && prev[lockIndex]) next[0] = prev[lockIndex];
        item.options = next;
        appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "reroll_options", deltaGold: -3500, balanceAfterGold: ch.gold });
        return { ok: true, item, gold: ch.gold };
      }, { idempotencyKey });
    },

    async npcBuy({ accountKey, serverId = "sukhothai", charId, itemId, qty = 1, idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const def = SERVER_NPC_SHOP[itemId];
        if (!def) throw createError(404, "ไม่พบสินค้า NPC");
        const count = Math.max(1, Math.min(99, Math.trunc(Number(qty || 1))));
        const totalCost = def.price * count;
        if (ch.gold < totalCost) throw createError(400, "ทองไม่เพียงพอ");
        ch.gold -= totalCost;
        if (def.field === "brahminBuffSec") {
          ch.buffs.brahminUntil = Math.max(Date.now(), ch.buffs.brahminUntil || 0) + def.amount * count * 1000;
        } else if (def.field === "akomPoints") {
          ch.akomPoints += def.amount * count;
        } else {
          ch.consumables[def.field] = (ch.consumables[def.field] || 0) + def.amount * count;
        }
        appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: `npc_buy_${itemId}`, deltaGold: -totalCost, balanceAfterGold: ch.gold });
        return { ok: true, gold: ch.gold, consumables: ch.consumables, akomPoints: ch.akomPoints };
      }, { idempotencyKey });
    },

    async npcSell({ accountKey, serverId = "sukhothai", charId, itemUid = "", materialId = "", qty = 1, sellAllJunk = false, idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        let soldGold = 0;
        let soldItemUid = "";

        if (itemUid) {
          const item = state.items[itemUid];
          if (!item || item.ownerCharId !== ch.charId || item.state !== "bag") {
            throw createError(404, "ไม่พบไอเทมในกระเป๋าที่ต้องการขาย");
          }
          const catalogPrice = Number(SERVER_ITEM_CATALOG[item.templateId]?.price || 80);
          const enhMult = 1 + Number(item.enhanceLevel || 0) * 0.15;
          soldGold = Math.max(10, Math.round(catalogPrice * 0.45 * enhMult));
          item.state = "sold";
          soldItemUid = item.uid;
        } else if (sellAllJunk) {
          for (const matId of SERVER_JUNK_MAT_IDS) {
            const owned = Math.max(0, Math.trunc(Number(ch.materials[matId] || 0)));
            if (owned > 0) {
              const unitPrice = Number(SERVER_MATERIAL_PRICES[matId] || 5);
              soldGold += unitPrice * owned;
              delete ch.materials[matId];
            }
          }
          if (soldGold <= 0) throw createError(400, "ไม่มีขยะมอนสเตอร์ในกระเป๋าให้ขาย");
        } else if (materialId) {
          const unitPrice = Number(SERVER_MATERIAL_PRICES[materialId] || 0);
          if (!unitPrice) throw createError(404, "ไม่พบชนิดวัตถุดิบนี้");
          const owned = Math.max(0, Math.trunc(Number(ch.materials[materialId] || 0)));
          const sellCount = Math.max(1, Math.min(owned, Math.trunc(Number(qty || 1))));
          if (owned < sellCount || sellCount <= 0) throw createError(400, "วัตถุดิบไม่พอขาย");
          soldGold = unitPrice * sellCount;
          ch.materials[materialId] = owned - sellCount;
          if (ch.materials[materialId] <= 0) delete ch.materials[materialId];
        } else {
          throw createError(400, "กรุณาระบุไอเทมหรือวัตถุดิบที่ต้องการขาย");
        }

        ch.gold = Math.max(0, Number(ch.gold || 0) + soldGold);
        appendLedger({
          idempotencyKey,
          serverId,
          accountKey,
          charId: ch.charId,
          reasonCode: itemUid ? "npc_sell_item" : sellAllJunk ? "npc_sell_all_junk" : `npc_sell_mat_${materialId}`,
          deltaGold: soldGold,
          balanceAfterGold: ch.gold,
          meta: { itemUid, materialId, sellAllJunk },
        });
        const items = Object.values(state.items).filter(
          (i) => i.ownerCharId === ch.charId && i.state !== "destroyed" && i.state !== "sold",
        );
        return { ok: true, soldGold, soldItemUid, gold: ch.gold, materials: ch.materials, items };
      }, { idempotencyKey });
    },

    async resetBuild({ accountKey, serverId = "sukhothai", charId, useScroll = false, idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        let goldCost = 0;
        if (useScroll || (ch.consumables.resetBuildScrolls || 0) > 0) {
          if ((ch.consumables.resetBuildScrolls || 0) < 1) throw createError(400, "ไม่มีใบรีเซ็ตบิลด์");
          ch.consumables.resetBuildScrolls -= 1;
        } else {
          goldCost = 25000;
          if (ch.gold < goldCost) throw createError(400, "ต้องใช้ทอง 25,000G หรือใบรีเซ็ตสเตตัส");
          ch.gold -= goldCost;
        }
        const spentStats = Object.values(ch.allocatedStats).reduce((s, v) => s + Number(v || 0), 0);
        const spentAkom = Object.values(ch.akomRanks).reduce((s, v) => s + Number(v || 0), 0);
        ch.statPoints += spentStats;
        ch.akomPoints += spentAkom;
        ch.allocatedStats = { str: 0, agi: 0, int: 0, vit: 0 };
        ch.akomRanks = {};
        appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "reset_build", deltaGold: -goldCost, balanceAfterGold: ch.gold });
        return { ok: true, statPoints: ch.statPoints, akomPoints: ch.akomPoints, gold: ch.gold };
      }, { idempotencyKey });
    },

    async reviveCharacter({ accountKey, serverId = "sukhothai", charId, mode = "shrine", idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        if (mode === "here") {
          if ((ch.consumables.reviveTalismans || 0) > 0) {
            ch.consumables.reviveTalismans -= 1;
            return { ok: true, mode: "talisman", lostExp: 0, gold: ch.gold, exp: ch.exp };
          }
          if (ch.gold < 1200) throw createError(400, "ไม่มีใบชุบและทองไม่ถึง 1,200G");
          ch.gold -= 1200;
          appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "revive_gold", deltaGold: -1200, balanceAfterGold: ch.gold });
          return { ok: true, mode: "gold", lostExp: 0, gold: ch.gold, exp: ch.exp };
        }
        const need = expToNextForLevel(ch.level);
        const penalty = Math.min(ch.exp, Math.round(need * 0.03));
        ch.exp = Math.max(0, ch.exp - penalty);
        return { ok: true, mode: "shrine", lostExp: penalty, gold: ch.gold, exp: ch.exp };
      }, { idempotencyKey });
    },

    async advanceClass({ accountKey, serverId = "sukhothai", charId, faction = "order", highClassId = "" }) {
      return withTransaction(({ ensureChar }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        if (ch.level < 15) throw createError(400, "ต้องถึง Lv.15 ก่อนเปลี่ยนคลาสขั้น 2");
        if (faction !== "order" && faction !== "chaos") throw createError(400, "เลือกฝ่ายธรรมะหรืออธรรมเท่านั้น");
        ch.faction = faction;
        ch.classTier = 2;
        if (highClassId) {
          if (ch.level < 35) throw createError(400, "ต้องถึง Lv.35 ก่อนเปลี่ยน High Class ขั้น 3");
          ch.classTier = 3;
          ch.highClassId = highClassId;
        }
        return { ok: true, character: ch };
      });
    },

    async savePreset({ accountKey, serverId = "sukhothai", charId, presetName = "farm" }) {
      return withTransaction(({ ensureChar }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        if (presetName !== "farm" && presetName !== "boss") throw createError(400, "พรีเซ็ตไม่ถูกต้อง");
        const equipped = {};
        for (const it of Object.values(state.items)) {
          if (it.ownerCharId === ch.charId && it.state === "equipped") equipped[it.slot] = it.uid;
        }
        ch.presets[presetName] = equipped;
        ch.presets.active = presetName;
        return { ok: true, presets: ch.presets };
      });
    },

    async claimEvent({ accountKey, serverId = "sukhothai", charId, claimKey, kind = "daily", idempotencyKey }) {
      return withTransaction(({ ensureChar }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const fullKey = `${accountKey}:${serverId}:${claimKey}`;
        if (state.eventClaims[fullKey]) throw createError(409, "รับรางวัลนี้ไปแล้ว");
        state.eventClaims[fullKey] = Date.now();
        // Bound consumables & stones only — zero raw gold minting
        ch.consumables.hpPotions += 2;
        ch.consumables.mpPotions += 2;
        if (kind === "season_pass") ch.consumables.enhanceStones += 1;
        return { ok: true, claimKey, consumables: ch.consumables };
      }, { idempotencyKey });
    },

    async sendMail({ serverId = "sukhothai", recipientCharId, recipientAccountKey, senderName = "ระบบบ้านศิลา", subject, body, goldAmount = 0, itemUid = "" }) {
      return withTransaction(() => {
        const mail = {
          id: `mail_${crypto.randomBytes(6).toString("hex")}`,
          serverId,
          recipientCharId,
          recipientAccountKey,
          senderName,
          subject,
          body,
          goldAmount: Math.max(0, Math.trunc(goldAmount)),
          itemUid,
          claimedAt: null,
          expiresAt: Date.now() + 14 * 86400_000,
          createdAt: Date.now(),
        };
        state.mailbox.push(mail);
        return { ok: true, mail };
      });
    },

    async listMail({ charId }) {
      return state.mailbox.filter((m) => m.recipientCharId === charId);
    },

    async claimMail({ accountKey, serverId = "sukhothai", charId, mailId, idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const mail = state.mailbox.find((m) => m.id === mailId && m.recipientCharId === ch.charId);
        if (!mail) throw createError(404, "ไม่พบจดหมาย");
        if (mail.claimedAt) throw createError(409, "รับของจากจดหมายฉบับนี้ไปแล้ว");
        mail.claimedAt = Date.now();
        if (mail.goldAmount > 0) {
          ch.gold += mail.goldAmount;
          appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "mailbox_claim", deltaGold: mail.goldAmount, balanceAfterGold: ch.gold, meta: { mailId } });
        }
        if (mail.itemUid && state.items[mail.itemUid]) {
          const it = state.items[mail.itemUid];
          it.ownerCharId = ch.charId;
          it.ownerAccountKey = accountKey;
          it.state = "bag";
        }
        return { ok: true, mail, gold: ch.gold };
      }, { idempotencyKey });
    },

    async listCodex({ accountKey, serverId = "sukhothai" }) {
      return Object.values(state.codex).filter((c) => c.accountKey === accountKey && c.serverId === serverId);
    },

    async recordCodexKill({ accountKey, serverId = "sukhothai", monsterKind, count = 1 }) {
      return withTransaction(() => {
        const key = `${accountKey}:${serverId}:monster:${monsterKind}`;
        if (!state.codex[key]) {
          state.codex[key] = { accountKey, serverId, entryId: monsterKind, kind: "monster", killsCount: 0, donated: false, milestoneClaimed: false, bonus: {} };
        }
        state.codex[key].killsCount += Math.max(1, Math.trunc(count));
        return { ok: true, entry: state.codex[key] };
      });
    },

    async donateGearToCodex({ accountKey, serverId = "sukhothai", charId, itemUid, idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const item = state.items[itemUid];
        if (!item || item.ownerCharId !== ch.charId || item.state !== "bag") {
          throw createError(404, "ต้องเป็นอุปกรณ์ในกระเป๋าเท่านั้น");
        }
        const key = `${accountKey}:${serverId}:gear:${item.templateId}`;
        if (state.codex[key]?.donated) {
          throw createError(409, "คุณได้บริจาคอุปกรณ์ชนิดนี้เข้าสมุดสะสมไปแล้ว");
        }
        item.state = "destroyed";
        const bonus = { atk: 2, hp: 20 };
        state.codex[key] = {
          accountKey,
          serverId,
          entryId: item.templateId,
          kind: "gear",
          killsCount: 0,
          donated: true,
          milestoneClaimed: true,
          bonus,
        };
        appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "codex_donate", deltaGold: 0, balanceAfterGold: ch.gold, meta: { templateId: item.templateId } });
        return { ok: true, entry: state.codex[key], itemState: item.state };
      }, { idempotencyKey });
    },

    async listStash({ accountKey, serverId = "sukhothai" }) {
      return Object.values(state.items).filter(
        (i) => i.ownerAccountKey === accountKey && i.serverId === serverId && i.state === "stash",
      );
    },

    async getStashSummary({ accountKey, serverId = "sukhothai" }) {
      const k = entKey(accountKey, serverId);
      const ent = state.entitlements[k];
      const vip = Boolean(ent && Number(ent.vipExpiresAt || 0) > Date.now());
      const items = Object.values(state.items).filter(
        (i) => i.ownerAccountKey === accountKey && i.serverId === serverId && i.state === "stash",
      );
      return {
        items,
        sharedGold: Math.max(0, Math.trunc(Number((state.stashGold && state.stashGold[k]) || 0))),
        maxSlots: vip ? 60 : 24,
        isVip: vip,
      };
    },

    async transferStash({ accountKey, serverId = "sukhothai", charId, itemUid, action = "deposit" }) {
      return withTransaction(({ ensureEnt, ensureChar, isVip }) => {
        const ent = ensureEnt(accountKey, serverId);
        const ch = ensureChar(accountKey, serverId, charId);
        const it = state.items[itemUid];
        if (!it || it.ownerAccountKey !== accountKey || it.serverId !== serverId || it.state === "destroyed") {
          throw createError(404, "ไม่พบไอเทม");
        }
        if (action === "deposit") {
          if (it.state !== "bag") throw createError(400, "ต้องถอดอุปกรณ์ลงกระเป๋าก่อนฝากคลัง");
          const maxSlots = isVip(ent) ? 60 : 24;
          const curCount = Object.values(state.items).filter(
            (i) => i.ownerAccountKey === accountKey && i.serverId === serverId && i.state === "stash",
          ).length;
          if (curCount >= maxSlots) throw createError(400, `คลังกลางเต็มแล้ว (${curCount}/${maxSlots} ช่อง)`);
          it.state = "stash";
        } else {
          if (it.state !== "stash") throw createError(400, "ไอเทมไม่อยู่ในคลังกลาง");
          it.ownerCharId = ch.charId;
          it.state = "bag";
        }
        return { ok: true, item: it };
      });
    },

    async transferStashGold({ accountKey, serverId = "sukhothai", charId, amount, action = "deposit", idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const clean = Math.max(0, Math.trunc(Number(amount || 0)));
        if (clean <= 0) throw createError(400, "กรุณาระบุจำนวนทองที่มากกว่า 0");
        if (!state.stashGold) state.stashGold = Object.create(null);
        const k = entKey(accountKey, serverId);
        const curStash = Math.max(0, Math.trunc(Number(state.stashGold[k] || 0)));
        if (action === "deposit") {
          if (ch.gold < clean) throw createError(400, "ทองในตัวไม่เพียงพอ");
          ch.gold -= clean;
          state.stashGold[k] = curStash + clean;
          appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "stash_gold_deposit", deltaGold: -clean, balanceAfterGold: ch.gold });
        } else {
          if (curStash < clean) throw createError(400, "ทองในคลังกลางไม่เพียงพอ");
          state.stashGold[k] = curStash - clean;
          ch.gold += clean;
          appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: "stash_gold_withdraw", deltaGold: clean, balanceAfterGold: ch.gold });
        }
        return { ok: true, sharedGold: state.stashGold[k], charGold: ch.gold };
      }, { idempotencyKey });
    },

    async clearTowerFloor({ accountKey, serverId = "sukhothai", charId, floor, idempotencyKey }) {
      return withTransaction(({ ensureChar, appendLedger }) => {
        const ch = ensureChar(accountKey, serverId, charId);
        const f = Math.max(1, Math.min(100, Math.trunc(Number(floor || ch.towerFloor))));
        if (f > ch.towerFloor) throw createError(400, "ยังไม่ปลดล็อกชั้นหอคอยนี้");
        if (f === ch.towerFloor && ch.towerFloor < 100) ch.towerFloor += 1;
        ch.consumables.enhanceStones += 1;
        if (f % 5 === 0) ch.consumables.optionStones += 1;
        appendLedger({ idempotencyKey, serverId, accountKey, charId: ch.charId, reasonCode: `tower_floor_${f}`, deltaGold: 0, balanceAfterGold: ch.gold });
        return { ok: true, towerFloor: ch.towerFloor, consumables: ch.consumables };
      }, { idempotencyKey });
    },

    async bindMentor({ serverId = "sukhothai", mentorCharId, discipleCharId }) {
      return withTransaction(() => {
        const mentor = state.characters[mentorCharId];
        const disciple = state.characters[discipleCharId];
        if (!mentor || !disciple || mentor.serverId !== serverId || disciple.serverId !== serverId) {
          throw createError(404, "ไม่พบตัวละครอาจารย์หรือศิษย์ในเซิร์ฟเวอร์นี้");
        }
        if (mentor.level < 30) throw createError(400, "อาจารย์ต้องมีเลเวล 30 ขึ้นไป");
        if (disciple.level >= 25) throw createError(400, "ศิษย์ต้องมีเลเวลต่ำกว่า 25");
        disciple.mentorId = mentor.charId;
        return { ok: true, mentorId: mentor.charId, discipleId: disciple.charId };
      });
    },

    getEconomyTelemetry(serverId = "") {
      let totalFaucet = 0;
      let totalSink = 0;
      const byReason = Object.create(null);
      for (const row of state.ledger) {
        if (serverId && row.serverId !== serverId) continue;
        byReason[row.reasonCode] = (byReason[row.reasonCode] || 0) + row.deltaGold;
        if (row.deltaGold > 0) totalFaucet += row.deltaGold;
        else if (row.deltaGold < 0) totalSink += Math.abs(row.deltaGold);
      }
      let circulatingGold = 0;
      for (const ch of Object.values(state.characters)) {
        if (!serverId || ch.serverId === serverId) circulatingGold += Number(ch.gold || 0);
      }
      let circulatingDiamonds = 0;
      for (const e of Object.values(state.entitlements)) {
        if (!serverId || e.serverId === serverId) circulatingDiamonds += Number(e.diamonds || 0);
      }
      const sinkRatio = totalFaucet > 0 ? Number((totalSink / totalFaucet).toFixed(3)) : 0;
      return {
        circulatingGold,
        circulatingDiamonds,
        totalFaucet,
        totalSink,
        sinkRatio,
        byReason,
        priceAlerts: state.priceAlerts.slice(0, 50),
        activeListings: state.listings.filter((l) => l.status === "active" && (!serverId || l.serverId === serverId)).length,
      };
    },

    async saveKvSnapshot(key, value) {
      if (pgInitPromise) await pgInitPromise;
      if (!pgPool) return false;
      try {
        await pgPool.query(
          `INSERT INTO kv_snapshots (snap_key, value_json, updated_at) VALUES ($1, $2::jsonb, NOW())
           ON CONFLICT (snap_key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
          [String(key), JSON.stringify(value)],
        );
        return true;
      } catch {
        return false;
      }
    },

    async loadKvSnapshot(key) {
      if (pgInitPromise) await pgInitPromise;
      if (!pgPool) return null;
      try {
        const r = await pgPool.query(`SELECT value_json FROM kv_snapshots WHERE snap_key = $1`, [String(key)]);
        return r.rows?.[0]?.value_json ?? null;
      } catch {
        return null;
      }
    },

    listGuilds(serverId = "sukhothai") {
      if (!state.guilds) state.guilds = Object.create(null);
      return Object.values(state.guilds)
        .filter((g) => !serverId || g.serverId === serverId)
        .map((g) => ({
          id: g.id,
          name: g.name,
          motto: g.motto,
          level: g.level,
          exp: g.exp,
          donatedGold: g.donatedGold,
          leaderName: g.leaderName,
          memberCount: Array.isArray(g.members) ? g.members.length : 0,
          members: Array.isArray(g.members) ? [...g.members] : [],
        }));
    },

    async createOnlineGuild({ serverId = "sukhothai", accountKey, memberName, name, motto }) {
      return withTransaction(() => {
        if (!state.guilds) state.guilds = Object.create(null);
        const cleanName = String(name || "").trim().slice(0, 22);
        if (cleanName.length < 2) throw createError(400, "ชื่อกิลด์ต้องยาวอย่างน้อย 2 ตัวอักษร");
        const exists = Object.values(state.guilds).find(
          (g) => g.serverId === serverId && g.name.toLowerCase() === cleanName.toLowerCase(),
        );
        if (exists) throw createError(409, "มีชื่อกิลด์นี้ในเซิร์ฟเวอร์แล้ว");
        for (const g of Object.values(state.guilds)) {
          if (g.serverId === serverId && Array.isArray(g.memberKeys) && g.memberKeys.includes(accountKey)) {
            throw createError(400, `คุณสังกัดกิลด์ "${g.name}" อยู่แล้ว`);
          }
        }
        const id = `guild_${crypto.randomBytes(6).toString("hex")}`;
        const guild = {
          id,
          serverId,
          name: cleanName,
          motto: String(motto || "รวมพลังพิทักษ์บ้านศิลา").trim().slice(0, 48),
          level: 1,
          exp: 0,
          donatedGold: 150,
          leaderAccountKey: accountKey,
          leaderName: memberName || "ผู้กล้า",
          members: [memberName || "ผู้กล้า"],
          memberKeys: [accountKey],
        };
        state.guilds[id] = guild;
        return { ok: true, guild };
      });
    },

    async joinOnlineGuild({ serverId = "sukhothai", guildId, accountKey, memberName }) {
      return withTransaction(() => {
        if (!state.guilds) state.guilds = Object.create(null);
        const target = state.guilds[guildId];
        if (!target || target.serverId !== serverId) throw createError(404, "ไม่พบกิลด์ที่ระบุ");
        for (const g of Object.values(state.guilds)) {
          if (g.serverId === serverId && Array.isArray(g.memberKeys) && g.memberKeys.includes(accountKey)) {
            if (g.id === guildId) return { ok: true, guild: g };
            throw createError(400, `กรุณาออกจากกิลด์ "${g.name}" ก่อน`);
          }
        }
        if ((target.members?.length || 0) >= 30) throw createError(400, "กิลด์เต็มแล้ว (30/30)");
        target.members.push(memberName || "ผู้กล้า");
        target.memberKeys.push(accountKey);
        return { ok: true, guild: target };
      });
    },

    async donateOnlineGuild({ guildId, amount }) {
      return withTransaction(() => {
        if (!state.guilds || !state.guilds[guildId]) throw createError(404, "ไม่พบกิลด์");
        const g = state.guilds[guildId];
        const add = Math.max(50, Math.trunc(Number(amount || 0)));
        g.donatedGold += add;
        g.exp += add;
        let leveledUp = false;
        while (g.level < 5 && g.exp >= g.level * 300) {
          g.exp -= g.level * 300;
          g.level += 1;
          leveledUp = true;
        }
        return { ok: true, guild: g, leveledUp };
      });
    },

    async leaveOnlineGuild({ guildId, accountKey, memberName }) {
      return withTransaction(() => {
        if (!state.guilds || !state.guilds[guildId]) return { ok: true };
        const g = state.guilds[guildId];
        g.memberKeys = (g.memberKeys || []).filter((k) => k !== accountKey);
        g.members = (g.members || []).filter((n) => n !== memberName);
        if (g.memberKeys.length === 0) {
          delete state.guilds[guildId];
        }
        return { ok: true };
      });
    },

    async creditCombatReward({
      accountKey,
      serverId = "sukhothai",
      charId,
      gold = 0,
      exp = 0,
      bonusStones = 0,
      bonusOptionStones = 0,
      bonusAntiBreak = 0,
      monsterId = "",
      idempotencyKey = "",
    }) {
      if (!accountKey || !charId) return null;
      return withTransaction(
        ({ ensureChar, appendLedger }) => {
          const ch = ensureChar(accountKey, serverId, charId);
          const rawGold = Math.max(0, Math.round(Number(gold) || 0));
          const thDate = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
          if (ch.dailyMobGoldDate !== thDate) {
            ch.dailyMobGoldDate = thDate;
            ch.dailyMobGoldEarned = 0;
          }
          const earnedToday = Number(ch.dailyMobGoldEarned || 0);
          let goldMult = 1.0;
          if (earnedToday >= 120_000) goldMult = 0.1;
          else if (earnedToday >= 60_000) goldMult = 0.3;
          const goldAdd = rawGold > 0 ? Math.max(1, Math.round(rawGold * goldMult)) : 0;
          ch.dailyMobGoldEarned = earnedToday + goldAdd;

          const expAdd = Math.max(0, Math.round(Number(exp) || 0));
          const stonesAdd = Math.max(0, Math.trunc(Number(bonusStones) || 0));
          const optAdd = Math.max(0, Math.trunc(Number(bonusOptionStones) || 0));
          const antiAdd = Math.max(0, Math.trunc(Number(bonusAntiBreak) || 0));

          ch.gold = Math.max(0, Number(ch.gold || 0) + goldAdd);
          ch.exp = Math.max(0, Number(ch.exp || 0) + expAdd);
          let leveledUp = false;
          while (ch.level < 120) {
            const need = expToNextForLevel(ch.level);
            if (ch.exp < need) break;
            ch.exp -= need;
            ch.level += 1;
            ch.statPoints = Number(ch.statPoints || 0) + 5;
            ch.akomPoints = Number(ch.akomPoints || 0) + 2;
            leveledUp = true;
          }
          if (!ch.consumables) ch.consumables = {};
          if (stonesAdd > 0) ch.consumables.enhanceStones = Number(ch.consumables.enhanceStones || 0) + stonesAdd;
          if (optAdd > 0) ch.consumables.optionStones = Number(ch.consumables.optionStones || 0) + optAdd;
          if (antiAdd > 0) ch.consumables.antiBreakTalismans = Number(ch.consumables.antiBreakTalismans || 0) + antiAdd;

          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: ch.charId,
            reasonCode: "combat_loot",
            deltaGold: goldAdd,
            deltaDiamonds: 0,
            balanceAfterGold: ch.gold,
            meta: { monsterId, expAdd, stonesAdd, optAdd, antiAdd },
          });

          if (pgPool && pgReady) {
            void pgPool
              .query(
                `UPDATE characters
                 SET level = $2, exp = $3, gold = $4, stat_points = $5, akom_points = $6, consumables_json = $7::jsonb, updated_at = NOW()
                 WHERE char_id = $1`,
                [
                  ch.charId,
                  ch.level,
                  ch.exp,
                  ch.gold,
                  ch.statPoints,
                  ch.akomPoints,
                  JSON.stringify(ch.consumables),
                ],
              )
              .catch(() => {});
          }

          return {
            ok: true,
            level: ch.level,
            exp: ch.exp,
            gold: ch.gold,
            leveledUp,
            consumables: ch.consumables,
          };
        },
        { idempotencyKey },
      );
    },

    async creditPaymentTopup({
      accountKey,
      serverId = "sukhothai",
      diamonds = 0,
      provider = "promptpay",
      externalTxnId = "",
      amountThb = 0,
    }) {
      if (!accountKey) throw createError(400, "ต้องระบุ accountKey");
      if (!externalTxnId) throw createError(400, "ต้องระบุ externalTxnId");
      const add = Math.max(1, Math.min(100000, Math.trunc(Number(diamonds) || 0)));
      const idempotencyKey = `pay_${String(provider)}_${String(externalTxnId)}`;
      return withTransaction(
        ({ ensureEnt, appendLedger }) => {
          const ent = ensureEnt(accountKey, serverId);
          ent.diamonds = Math.max(0, Number(ent.diamonds || 0) + add);
          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: "",
            reasonCode: `payment_topup_${String(provider)}`,
            deltaGold: 0,
            deltaDiamonds: add,
            balanceAfterGold: 0,
            meta: { amountThb: Number(amountThb || 0), externalTxnId },
          });
          return {
            ok: true,
            accountKey,
            serverId,
            diamonds: ent.diamonds,
            credited: add,
            externalTxnId,
          };
        },
        { idempotencyKey },
      );
    },

    getLiveRankings({ serverId = "sukhothai", category = "cp", limit = 20 } = {}) {
      const lim = Math.max(1, Math.min(50, Math.trunc(Number(limit) || 20)));
      const cat = String(category || "cp").toLowerCase();
      if (cat === "guild") {
        const guilds = Object.values(state.guilds || {})
          .filter((g) => !serverId || g.serverId === serverId)
          .map((g) => ({
            id: g.id,
            name: g.name,
            leaderName: g.leaderName,
            level: Number(g.level || 1),
            memberCount: Array.isArray(g.members) ? g.members.length : 0,
            donatedGold: Number(g.donatedGold || 0),
            score: Number(g.level || 1) * 10000 + Number(g.donatedGold || 0),
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, lim)
          .map((g, idx) => ({ rank: idx + 1, ...g }));
        return guilds;
      }

      const itemsByChar = Object.create(null);
      for (const item of Object.values(state.items || {})) {
        if (item && item.state === "equipped" && item.ownerCharId) {
          if (!itemsByChar[item.ownerCharId]) itemsByChar[item.ownerCharId] = [];
          itemsByChar[item.ownerCharId].push(item);
        }
      }

      const rows = Object.values(state.characters || {})
        .filter((ch) => ch && (!serverId || ch.serverId === serverId))
        .map((ch) => {
          const eq = itemsByChar[ch.charId] || [];
          const stats = ch.allocatedStats || {};
          const statSum =
            Number(stats.str || 0) + Number(stats.agi || 0) + Number(stats.int || 0) + Number(stats.vit || 0);
          let eqCp = 0;
          for (const it of eq) {
            const mult = 1 + Number(it.enhanceLevel || 0) * 0.14;
            eqCp += Math.round(
              (Number(it.atkBonus || 0) * 3.2 +
                Number(it.defBonus || 0) * 2.4 +
                Number(it.hpBonus || 0) * 0.35 +
                Number(it.critBonus || 0) * 180) *
                mult,
            );
          }
          const cp =
            Math.round(Number(ch.level || 1) * 185 + statSum * 6 + Number(ch.classTier || 1) * 450 + Number(ch.towerFloor || 1) * 25) +
            eqCp;
          return {
            charId: ch.charId,
            displayName: ch.displayName || "ผู้กล้าบ้านศิลา",
            heroClass: ch.heroClass || "muaythai",
            highClassId: ch.highClassId || "",
            faction: ch.faction || "neutral",
            level: Number(ch.level || 1),
            gold: Number(ch.gold || 0),
            towerFloor: Number(ch.towerFloor || 1),
            cp,
          };
        });

      rows.sort((a, b) => {
        if (cat === "level") return b.level - a.level || b.cp - a.cp;
        if (cat === "gold") return b.gold - a.gold || b.cp - a.cp;
        if (cat === "tower") return b.towerFloor - a.towerFloor || b.cp - a.cp;
        return b.cp - a.cp || b.level - a.level;
      });
      return rows.slice(0, lim).map((r, idx) => ({ rank: idx + 1, ...r }));
    },

    listAuctions({ serverId = "sukhothai", q = "" } = {}) {
      if (!Array.isArray(state.auctions)) state.auctions = [];
      const now = Date.now();
      const search = String(q || "").trim().toLowerCase();
      return state.auctions
        .filter((a) => {
          if (!a || a.status !== "active") return false;
          if (Number(a.endsAt || 0) <= now) return false;
          if (serverId && a.serverId !== serverId) return false;
          if (search && !String(a.item?.nameTh || "").toLowerCase().includes(search)) return false;
          return true;
        })
        .sort((a, b) => Number(a.endsAt || 0) - Number(b.endsAt || 0))
        .slice(0, 60);
    },

    async createAuction({
      accountKey,
      serverId = "sukhothai",
      charId,
      itemUid,
      startPrice = 100,
      buyoutPrice = 0,
      durationHours = 12,
      idempotencyKey = "",
    }) {
      return withTransaction(
        ({ ensureChar }) => {
          if (!Array.isArray(state.auctions)) state.auctions = [];
          const seller = ensureChar(accountKey, serverId, charId);
          const item = state.items[String(itemUid || "")];
          if (!item || item.ownerCharId !== seller.charId) throw createError(404, "ไม่พบไอเทมของคุณ");
          if (item.state !== "bag") throw createError(400, "กรุณาถอดไอเทมลงกระเป๋าก่อนประมูล");
          if (item.locked || item.tradable === false) throw createError(400, "ไอเทมติดตัวหรือล็อกอยู่ ไม่สามารถประมูลได้");

          const start = Math.max(50, Math.min(50_000_000, Math.trunc(Number(startPrice) || 100)));
          const buyout =
            Number(buyoutPrice || 0) > start
              ? Math.min(80_000_000, Math.trunc(Number(buyoutPrice)))
              : 0;
          const hrs = Math.max(1, Math.min(48, Math.trunc(Number(durationHours) || 12)));
          item.state = "auction";
          const auction = {
            id: `auc_${crypto.randomBytes(6).toString("hex")}`,
            serverId,
            sellerAccountKey: accountKey,
            sellerCharId: seller.charId,
            sellerName: seller.displayName || "ผู้กล้า",
            itemUid: item.uid,
            item: {
              templateId: item.templateId,
              nameTh: item.nameTh,
              slot: item.slot,
              rarity: item.rarity,
              gradeColor: item.gradeColor || 1,
              enhanceLevel: Number(item.enhanceLevel || 0),
              atkBonus: Number(item.atkBonus || 0),
              defBonus: Number(item.defBonus || 0),
              hpBonus: Number(item.hpBonus || 0),
              critBonus: Number(item.critBonus || 0),
              minLevel: Number(item.minLevel || 1),
            },
            startPrice: start,
            currentBid: start,
            buyoutPrice: buyout,
            highBidderAccountKey: "",
            highBidderCharId: "",
            highBidderName: "",
            bidCount: 0,
            status: "active",
            createdAt: Date.now(),
            endsAt: Date.now() + hrs * 3600_000,
          };
          state.auctions.unshift(auction);
          if (state.auctions.length > 300) state.auctions.length = 300;
          return { ok: true, auction };
        },
        { idempotencyKey },
      );
    },

    async placeAuctionBid({
      accountKey,
      serverId = "sukhothai",
      charId,
      auctionId,
      bidAmount = 0,
      buyout = false,
      idempotencyKey = "",
    }) {
      return withTransaction(
        ({ ensureChar, appendLedger }) => {
          if (!Array.isArray(state.auctions)) state.auctions = [];
          const bidder = ensureChar(accountKey, serverId, charId);
          const auction = state.auctions.find((a) => a.id === String(auctionId || ""));
          if (!auction || auction.status !== "active") throw createError(404, "ไม่พบรายการประมูลที่เปิดอยู่");
          if (Number(auction.endsAt || 0) <= Date.now()) {
            auction.status = "expired";
            const expItem = state.items[auction.itemUid];
            if (expItem && expItem.state === "auction") {
              if (auction.highBidderCharId && state.characters[auction.highBidderCharId]) {
                expItem.ownerCharId = auction.highBidderCharId;
                expItem.ownerAccountKey = auction.highBidderAccountKey;
              }
              expItem.state = "bag";
            }
            throw createError(400, "รายการประมูลนี้หมดเวลาแล้ว");
          }
          if (auction.sellerCharId === bidder.charId) throw createError(400, "ไม่สามารถประมูลไอเทมของตัวเองได้");

          const isBuyout =
            Boolean(buyout) ||
            (auction.buyoutPrice > 0 && Number(bidAmount || 0) >= auction.buyoutPrice);
          const minRequired = auction.bidCount === 0 ? auction.startPrice : Math.ceil(auction.currentBid * 1.05);
          const payGold = isBuyout && auction.buyoutPrice > 0 ? auction.buyoutPrice : Math.trunc(Number(bidAmount) || 0);
          if (payGold < minRequired && !isBuyout) {
            throw createError(400, `ราคาประมูลขั้นต่ำคือ ${minRequired.toLocaleString()} G`);
          }
          if (Number(bidder.gold || 0) < payGold) {
            throw createError(400, "ทองคำไม่เพียงพอสำหรับประมูล");
          }

          if (auction.highBidderCharId && state.characters[auction.highBidderCharId]) {
            const prevBidder = state.characters[auction.highBidderCharId];
            prevBidder.gold = Number(prevBidder.gold || 0) + Number(auction.currentBid || 0);
            appendLedger({
              idempotencyKey: `${idempotencyKey || auction.id}_refund_${auction.bidCount}`,
              serverId,
              accountKey: prevBidder.accountKey,
              charId: prevBidder.charId,
              reasonCode: "auction_outbid_refund",
              deltaGold: Number(auction.currentBid || 0),
              deltaDiamonds: 0,
              balanceAfterGold: prevBidder.gold,
              meta: { auctionId: auction.id },
            });
          }

          bidder.gold = Number(bidder.gold || 0) - payGold;
          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: bidder.charId,
            reasonCode: isBuyout ? "auction_buyout" : "auction_bid_lock",
            deltaGold: -payGold,
            deltaDiamonds: 0,
            balanceAfterGold: bidder.gold,
            meta: { auctionId: auction.id },
          });

          auction.currentBid = payGold;
          auction.highBidderAccountKey = accountKey;
          auction.highBidderCharId = bidder.charId;
          auction.highBidderName = bidder.displayName || "ผู้กล้า";
          auction.bidCount = Number(auction.bidCount || 0) + 1;

          if (isBuyout) {
            const taxGold = Math.max(1, Math.round(payGold * 0.08));
            const netGold = Math.max(1, payGold - taxGold);
            const seller = state.characters[auction.sellerCharId];
            if (seller) {
              seller.gold = Number(seller.gold || 0) + netGold;
              appendLedger({
                idempotencyKey: `${idempotencyKey || auction.id}_settle`,
                serverId,
                accountKey: seller.accountKey,
                charId: seller.charId,
                reasonCode: "auction_sale_payout",
                deltaGold: netGold,
                deltaDiamonds: 0,
                balanceAfterGold: seller.gold,
                meta: { auctionId: auction.id, taxGold },
              });
            }
            const item = state.items[auction.itemUid];
            if (item) {
              item.ownerCharId = bidder.charId;
              item.ownerAccountKey = accountKey;
              item.state = "bag";
            }
            auction.status = "sold";
            auction.settledAt = Date.now();
          }

          return { ok: true, auction, gold: bidder.gold, settled: isBuyout };
        },
        { idempotencyKey },
      );
    },

    isDbReady() {
      return Boolean(pgPool && pgReady);
    },

    async waitForDbInit() {
      if (pgInitPromise) await pgInitPromise;
      return Boolean(pgPool && pgReady);
    },
  };
}
