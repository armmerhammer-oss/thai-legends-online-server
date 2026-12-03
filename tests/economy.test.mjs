import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGatewayApp } from "../server_gateway.mjs";
import { renderAdminDashboardHtml } from "../admin_panel.mjs";

async function startTempGateway(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tlo-gw-test-"));
  const app = createGatewayApp({
    dataDir,
    port: 0,
    host: "127.0.0.1",
    adminKey: "test-admin-secret-key",
    exposeTestOtp: true,
    disableRateLimit: true,
    spawnGodot: "0",
  });
  const { port } = await app.start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const openClients = [];

  t.after(async () => {
    for (const c of openClients) {
      try {
        c.close();
      } catch {}
    }
    await app.stop();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  });

  async function api(urlPath, { method = "GET", token = "", body = undefined } = {}) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  function connectWs() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/realm`);
      const queue = [];
      const waiters = [];
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        let matched = false;
        for (let i = 0; i < waiters.length; i++) {
          if (waiters[i](msg)) {
            waiters.splice(i, 1);
            matched = true;
            break;
          }
        }
        if (!matched) queue.push(msg);
      });
      ws.addEventListener("open", () => {
        const client = {
          send: (obj) => ws.send(JSON.stringify(obj)),
          nextMatching: (pred, timeoutMs = 3000) =>
            new Promise((res, rej) => {
              const idx = queue.findIndex(pred);
              if (idx >= 0) {
                res(queue.splice(idx, 1)[0]);
                return;
              }
              const timer = setTimeout(() => rej(new Error("Timed out waiting for WS message")), timeoutMs);
              waiters.push((m) => {
                if (pred(m)) {
                  clearTimeout(timer);
                  res(m);
                  return true;
                }
                return false;
              });
            }),
          close: () => {
            try {
              ws.close();
            } catch {}
          },
        };
        openClients.push(client);
        resolve(client);
      });
      ws.addEventListener("error", reject);
    });
  }

  return { app, api, connectWs, dataDir };
}

test("Auth 3 channels: Email OTP, usergm pending + GM audit, Single Active Session", async (t) => {
  const { app, api, connectWs, dataDir } = await startTempGateway(t);

  // 1) Register standard account with email -> starts with email_verified=false
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: { username: "playerone", password: "pw1234", email: "p1@example.com" },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.ok, true);
  assert.equal(reg.json.account.email_verified, false);
  assert.ok(reg.json.dev_otp && reg.json.dev_otp.length === 6);

  // Market list denied before OTP verification
  const charId = "char_p1_0001";
  await app.store.getCharacterState({ accountKey: "playerone", serverId: "sukhothai", charId, defaults: { level: 35 } });
  const spawn = await app.store.spawnItem({
    accountKey: "playerone",
    serverId: "sukhothai",
    charId,
    templateId: "wpn_hanuman_fist",
  });
  const unverifiedList = await api("/api/market/list", {
    method: "POST",
    token: reg.json.token,
    body: { server_id: "sukhothai", char_id: charId, item_uid: spawn.item.uid, price_gold: 500 },
  });
  assert.equal(unverifiedList.status, 403);
  assert.equal(unverifiedList.json.code, "verify_required");

  // Verify wrong OTP fails, correct OTP passes
  const badOtp = await api("/api/auth/verify-otp", {
    method: "POST",
    token: reg.json.token,
    body: { code: "000000" },
  });
  assert.equal(badOtp.status, 400);
  const okOtp = await api("/api/auth/verify-otp", {
    method: "POST",
    token: reg.json.token,
    body: { code: reg.json.dev_otp },
  });
  assert.equal(okOtp.status, 200);
  assert.equal(okOtp.json.email_verified, true);

  // 2) Register usergm* -> forced pending + logged in GM audit
  const regGm = await api("/api/auth/register", {
    method: "POST",
    body: { username: "usergm99", password: "pw1234", email: "gm@example.com" },
  });
  assert.equal(regGm.status, 201);
  assert.equal(regGm.json.pending, true);
  assert.equal(regGm.json.requires_gm_approval, true);
  const loginPending = await api("/api/auth/login", {
    method: "POST",
    body: { username: "usergm99", password: "pw1234" },
  });
  assert.equal(loginPending.status, 403);
  const snap = app.buildAdminSnapshot();
  assert.ok(snap.audit.some((a) => a.action === "register_password" && a.target === "usergm99"));

  // 3) Single Active Session: WS kick + HTTP 401 session_replaced
  const ws1 = await connectWs();
  ws1.send({ type: "hello", token: reg.json.token, name: "P1", classId: "brahmin", serverId: "sukhothai", mapId: "ban_sila_town", channelId: "ch1" });
  const w1Welcome = await ws1.nextMatching((m) => m.type === "welcome");
  assert.ok(w1Welcome.id);
  assert.equal(w1Welcome.room, "sukhothai:ban_sila_town:ch1");

  const login2 = await api("/api/auth/login", {
    method: "POST",
    body: { username: "playerone", password: "pw1234" },
  });
  assert.equal(login2.status, 200);
  assert.notEqual(login2.json.token, reg.json.token);

  // Old token fails HTTP with session_replaced
  const oldHttp = await api("/api/auth/me", { token: reg.json.token });
  assert.equal(oldHttp.status, 401);
  assert.equal(oldHttp.json.session_replaced, true);
  assert.equal(oldHttp.json.kicked, true);

  // New WS with new token kicks ws1
  const ws2 = await connectWs();
  ws2.send({ type: "hello", token: login2.json.token, name: "P1", classId: "brahmin", serverId: "sukhothai", mapId: "ban_sila_town", channelId: "ch1" });
  const kickedMsg = await ws1.nextMatching((m) => m.type === "session_replaced");
  assert.equal(kickedMsg.type, "session_replaced");
  const w2Welcome = await ws2.nextMatching((m) => m.type === "welcome");
  assert.ok(w2Welcome.id);

  // 4) Unverified 3-day deadline enforcement on login
  const regLate = await api("/api/auth/register", {
    method: "POST",
    body: { username: "lateuser", password: "pw1234", email: "late@example.com" },
  });
  assert.equal(regLate.status, 201);
  const accFile = path.join(dataDir, "accounts.json");
  const accDb = JSON.parse(fs.readFileSync(accFile, "utf8"));
  accDb.accounts.lateuser.otp_deadline_at = Date.now() - 1000;
  fs.writeFileSync(accFile, JSON.stringify(accDb, null, 2), "utf8");
  const lateLogin = await api("/api/auth/login", {
    method: "POST",
    body: { username: "lateuser", password: "pw1234" },
  });
  assert.equal(lateLogin.status, 403);
  assert.equal(lateLogin.json.require_email_verification, true);
});

test("Anti-cheat: client-forged gold rejected, WS warp range check, multi-channel chat & megaphone", async (t) => {
  const { api, connectWs } = await startTempGateway(t);
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: { username: "knight01", password: "pw1234", email: "k1@example.com" },
  });
  const token = reg.json.token;
  const charId = "char_k01_0001";

  // Attempt forging 999,999,999 gold via /api/characters and /api/player/sync
  const charSave = await api("/api/characters", {
    method: "POST",
    token,
    body: {
      slot_index: 0,
      character_id: charId,
      display_name: "ขุนพลหนึ่ง",
      hero_class: "brahmin",
      server_id: "sukhothai",
      level: 10,
      gold: 999999999,
      payload: { gold: 999999999, diamonds: 888888 },
    },
  });
  assert.equal(charSave.status, 200);
  assert.equal(charSave.json.character.gold, 220);

  const syncRes = await api("/api/player/sync", {
    method: "POST",
    token,
    body: { server_id: "sukhothai", character_id: charId, character_name: "ขุนพลหนึ่ง", hero_class: "brahmin", level: 10, gold: 999999, diamonds: 77777 },
  });
  assert.equal(syncRes.status, 200);
  assert.equal(syncRes.json.gold, 220);
  assert.equal(syncRes.json.diamonds, 0);

  // WS warp validation + multi-channel chat + megaphone
  const ws = await connectWs();
  ws.send({ type: "hello", token, name: "ขุนพลหนึ่ง", classId: "brahmin", serverId: "sukhothai", mapId: "ban_sila_town", channelId: "ch1" });
  await ws.nextMatching((m) => m.type === "welcome");

  // Too far from portal anchor (at x=0, z=2.5 vs portal at x=18, z=2)
  ws.send({ type: "warp", targetMapId: "bamboo_forest" });
  const badWarp = await ws.nextMatching((m) => m.type === "error");
  assert.equal(badWarp.code, "warp_out_of_range");

  // Walk close to portal anchor in realistic movement ticks (avoid anti-speedhack clamp) then warp
  for (let xPos = 1.4; xPos <= 17.6; xPos += 1.4) {
    await new Promise((r) => setTimeout(r, 60));
    ws.send({ type: "move", x: xPos, z: 2.0, yaw: 0, anim: "run" });
  }
  await new Promise((r) => setTimeout(r, 60));
  ws.send({ type: "move", x: 17.8, z: 2.0, yaw: 0, anim: "run" });
  ws.send({ type: "warp", targetMapId: "bamboo_forest" });
  const okWarp = await ws.nextMatching((m) => m.type === "warped");
  assert.equal(okWarp.mapId, "bamboo_forest");

  // Megaphone broadcast + 30s cooldown
  ws.send({ type: "megaphone", text: "ตั้งตี้นาคาบอส CH1!" });
  const mega1 = await ws.nextMatching((m) => m.type === "marquee");
  assert.ok(mega1.text.includes("ตั้งตี้นาคาบอส CH1!"));
  ws.send({ type: "megaphone", text: "สแปมซ้ำ" });
  const megaCd = await ws.nextMatching((m) => m.type === "error");
  assert.equal(megaCd.code, "megaphone_cooldown");
});

test("Marketplace 10 concurrent buyers race, 15% tax, 2% deposit, Price Anomaly, Offline Seller Mail", async (t) => {
  const { app, api } = await startTempGateway(t);

  // Create seller (Lv.35, verified email, seeded gold 2000)
  const sellerReg = await api("/api/auth/register", {
    method: "POST",
    body: { username: "seller01", password: "pw1234", email: "s@example.com" },
  });
  await api("/api/auth/verify-otp", { method: "POST", token: sellerReg.json.token, body: { code: sellerReg.json.dev_otp } });
  const sellerCharId = "char_seller_01";
  await app.store.getCharacterState({ accountKey: "seller01", serverId: "sukhothai", charId: sellerCharId, defaults: { level: 35 } });
  await app.store.grantCurrency({ accountKey: "seller01", serverId: "sukhothai", charId: sellerCharId, deltaGold: 2000, reasonCode: "test_seed" });
  const spawned = await app.store.spawnItem({ accountKey: "seller01", serverId: "sukhothai", charId: sellerCharId, templateId: "wpn_hanuman_fist" });

  // Normal priced listing (1000G -> 2% deposit = 20G)
  const listRes = await api("/api/market/list", {
    method: "POST",
    token: sellerReg.json.token,
    body: { server_id: "sukhothai", char_id: sellerCharId, item_uid: spawned.item.uid, price_gold: 1000 },
  });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.json.listing.depositGold, 20);
  const listingId = listRes.json.listing.id;

  // Create 10 verified buyers with 5,000G each
  const buyers = [];
  for (let i = 0; i < 10; i++) {
    const u = `buyer_${i}`;
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: { username: u, password: "pw1234", email: `${u}@example.com` },
    });
    await api("/api/auth/verify-otp", { method: "POST", token: reg.json.token, body: { code: reg.json.dev_otp } });
    const cid = `char_buyer_${i}`;
    await app.store.getCharacterState({ accountKey: u, serverId: "sukhothai", charId: cid, defaults: { level: 30 } });
    await app.store.grantCurrency({ accountKey: u, serverId: "sukhothai", charId: cid, deltaGold: 5000, reasonCode: "test_seed" });
    buyers.push({ u, token: reg.json.token, cid });
  }

  // Fire 10 simultaneous purchase requests for the SAME listingId
  const raceResults = await Promise.all(
    buyers.map((b) =>
      api("/api/market/buy", {
        method: "POST",
        token: b.token,
        body: { server_id: "sukhothai", char_id: b.cid, listing_id: listingId },
      }),
    ),
  );
  const winners = raceResults.filter((r) => r.status === 200 && r.json.ok);
  const conflicts = raceResults.filter((r) => r.status === 409 || r.status === 404);
  assert.equal(winners.length, 1);
  assert.equal(conflicts.length, 9);
  assert.equal(winners[0].json.taxGold, 150);
  assert.equal(winners[0].json.sellerProceeds, 870);

  // Seller receives net payout (850G + 20G deposit refund = 870G) in Server Mailbox & cannot double-claim
  const mbRes = await api(`/api/mailbox?server_id=sukhothai&char_id=${sellerCharId}`, { token: sellerReg.json.token });
  assert.equal(mbRes.status, 200);
  assert.ok(mbRes.json.mail.length >= 1);
  const payoutMail = mbRes.json.mail[0];
  assert.equal(payoutMail.goldAmount, 870);

  const claim1 = await api("/api/mailbox/claim", {
    method: "POST",
    token: sellerReg.json.token,
    body: { server_id: "sukhothai", char_id: sellerCharId, mail_id: payoutMail.id },
  });
  assert.equal(claim1.status, 200);
  const claim2 = await api("/api/mailbox/claim", {
    method: "POST",
    token: sellerReg.json.token,
    body: { server_id: "sukhothai", char_id: sellerCharId, mail_id: payoutMail.id },
  });
  assert.equal(claim2.status, 409);

  // Price Anomaly alert triggered (> 5x median: fallback median 2560 * 5 = 12800 -> 15000G)
  const spawned2 = await app.store.spawnItem({ accountKey: "seller01", serverId: "sukhothai", charId: sellerCharId, templateId: "wpn_hanuman_fist" });
  const anomalyList = await api("/api/market/list", {
    method: "POST",
    token: sellerReg.json.token,
    body: { server_id: "sukhothai", char_id: sellerCharId, item_uid: spawned2.item.uid, price_gold: 15000 },
  });
  assert.equal(anomalyList.status, 200);
  assert.equal(anomalyList.json.priceAnomaly, true);
  const snap = app.buildAdminSnapshot();
  assert.ok(snap.economy.priceAlerts.length >= 1);
  const adminHtml = renderAdminDashboardHtml("csrf", snap);
  assert.ok(adminHtml.includes("Faucet / Sink"));
});

test("Direct Trade 5% tax & cancel rollback, +6 Enhance break vs Anti-Break, Codex Donate, Pity Craft, Reset", async (t) => {
  const { app, api } = await startTempGateway(t);

  const uA = await api("/api/auth/register", { method: "POST", body: { username: "tradeA", password: "pw1234", email: "a@ex.com" } });
  const uB = await api("/api/auth/register", { method: "POST", body: { username: "tradeB", password: "pw1234", email: "b@ex.com" } });
  await api("/api/auth/verify-otp", { method: "POST", token: uA.json.token, body: { code: uA.json.dev_otp } });
  await api("/api/auth/verify-otp", { method: "POST", token: uB.json.token, body: { code: uB.json.dev_otp } });

  const cA = "char_trade_A";
  const cB = "char_trade_B";
  await app.store.getCharacterState({ accountKey: "tradea", serverId: "sukhothai", charId: cA, defaults: { level: 35 } });
  await app.store.getCharacterState({ accountKey: "tradeb", serverId: "sukhothai", charId: cB, defaults: { level: 35 } });
  await app.store.grantCurrency({ accountKey: "tradea", serverId: "sukhothai", charId: cA, deltaGold: 200000, deltaDiamonds: 500, reasonCode: "seed" });
  await app.store.grantCurrency({ accountKey: "tradeb", serverId: "sukhothai", charId: cB, deltaGold: 20000, reasonCode: "seed" });

  // Direct Trade cancel releases escrow item back to bag
  const itemA1 = (await app.store.spawnItem({ accountKey: "tradea", serverId: "sukhothai", charId: cA, templateId: "ring_silver_naga" })).item;
  const trCancel = await api("/api/trade/create", {
    method: "POST",
    token: uA.json.token,
    body: { server_id: "sukhothai", initiator_char_id: cA, partner_account_key: "tradeb", partner_char_id: cB },
  });
  assert.equal(trCancel.status, 200);
  const tid1 = trCancel.json.trade.id;
  await api("/api/trade/offer", { method: "POST", token: uA.json.token, body: { trade_id: tid1, gold: 1000, item_uids: [itemA1.uid] } });
  assert.equal(app.store.getStateRef().items[itemA1.uid].state, "escrow");
  await api("/api/trade/cancel", { method: "POST", token: uB.json.token, body: { trade_id: tid1 } });
  assert.equal(app.store.getStateRef().items[itemA1.uid].state, "bag");

  // Direct Trade 2-step Lock -> Confirm with 5% tax
  const tr2 = (await api("/api/trade/create", {
    method: "POST",
    token: uA.json.token,
    body: { server_id: "sukhothai", initiator_char_id: cA, partner_account_key: "tradeb", partner_char_id: cB },
  })).json.trade.id;
  await api("/api/trade/offer", { method: "POST", token: uA.json.token, body: { trade_id: tr2, gold: 1000, item_uids: [itemA1.uid] } });
  await api("/api/trade/lock", { method: "POST", token: uA.json.token, body: { trade_id: tr2 } });
  await api("/api/trade/lock", { method: "POST", token: uB.json.token, body: { trade_id: tr2 } });
  await api("/api/trade/confirm", { method: "POST", token: uA.json.token, body: { trade_id: tr2 } });
  const c2 = await api("/api/trade/confirm", { method: "POST", token: uB.json.token, body: { trade_id: tr2 } });
  assert.equal(c2.status, 200);
  assert.equal(c2.json.completed, true);
  assert.equal(c2.json.totalTax, 50);
  assert.equal(app.store.getStateRef().items[itemA1.uid].ownerCharId, cB);

  // +6 Enhancement permanent break without Anti-Break vs protection with Anti-Break
  const st = app.store.getStateRef();
  const chBState = st.characters[cB];
  chBState.consumables.enhanceStones = 20;
  chBState.consumables.antiBreakTalismans = 2;
  chBState.materials.iron_ingot = 30;
  chBState.materials.teak_plank = 30;
  const itBreak = (await app.store.spawnItem({ accountKey: "tradeb", serverId: "sukhothai", charId: cB, templateId: "wpn_nampu_blade", enhanceLevel: 5 })).item;
  const itSafe = (await app.store.spawnItem({ accountKey: "tradeb", serverId: "sukhothai", charId: cB, templateId: "wpn_nampu_blade", enhanceLevel: 5 })).item;
  const brkRes = await app.store.enhanceItem({ accountKey: "tradeb", serverId: "sukhothai", charId: cB, itemUid: itBreak.uid, useAntiBreak: false, rng: () => 0.99 });
  assert.equal(brkRes.outcome, "broken");
  assert.equal(itBreak.state, "destroyed");
  const safeRes = await app.store.enhanceItem({ accountKey: "tradeb", serverId: "sukhothai", charId: cB, itemUid: itSafe.uid, useAntiBreak: true, rng: () => 0.99 });
  assert.equal(safeRes.outcome, "anti_break");
  assert.equal(itSafe.state, "bag");

  // Codex Gear Donate permanent destruction + bonus once
  const donate1 = await api("/api/codex/donate", { method: "POST", token: uB.json.token, body: { server_id: "sukhothai", char_id: cB, item_uid: itSafe.uid } });
  assert.equal(donate1.status, 200);
  assert.equal(donate1.json.itemState, "destroyed");
  const itDup = (await app.store.spawnItem({ accountKey: "tradeb", serverId: "sukhothai", charId: cB, templateId: "wpn_nampu_blade" })).item;
  const donateDup = await api("/api/codex/donate", { method: "POST", token: uB.json.token, body: { server_id: "sukhothai", char_id: cB, item_uid: itDup.uid } });
  assert.equal(donateDup.status, 409);

  // Boss Pity Crafting + Build Reset (25,000G) via HTTP (fetch fresh state ref after failed donateDup rollback!)
  const chAState = app.store.getStateRef().characters[cA];
  chAState.materials.buffalo_horn_shard = 40;
  chAState.materials.iron_ingot = 30;
  const pityRes = await api("/api/economy/craft", { method: "POST", token: uA.json.token, body: { server_id: "sukhothai", char_id: cA, recipe_id: "pity_buffalo_aegis" } });
  assert.equal(pityRes.status, 200);
  assert.equal(pityRes.json.craftedItem.templateId, "off_buffalo_aegis");

  const goldBeforeReset = pityRes.json.gold;
  const resetRes = await api("/api/economy/reset-build", { method: "POST", token: uA.json.token, body: { server_id: "sukhothai", char_id: cA } });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.json.gold, goldBeforeReset - 25000);

  // Shared Stash Gold Vault & Dynamic Free(24) vs VIP(60) Stash Slot Cap
  chAState.gold = 2000;
  const depGold = await api("/api/stash/gold", { method: "POST", token: uA.json.token, body: { server_id: "sukhothai", char_id: cA, amount: 500, direction: "deposit" } });
  assert.equal(depGold.status, 200);
  assert.equal(depGold.json.sharedGold, 500);
  assert.equal(depGold.json.charGold, 1500);

  const stashGet1 = await api("/api/stash?server_id=sukhothai", { token: uA.json.token });
  assert.equal(stashGet1.status, 200);
  assert.equal(stashGet1.json.sharedGold, 500);
  assert.equal(stashGet1.json.maxSlots, 24);

  const wdGold = await api("/api/stash/gold", { method: "POST", token: uA.json.token, body: { server_id: "sukhothai", char_id: cA, amount: 200, direction: "withdraw" } });
  assert.equal(wdGold.status, 200);
  assert.equal(wdGold.json.sharedGold, 300);
  assert.equal(wdGold.json.charGold, 1700);
});

test("gather skillId, npc-sell, combat daily diminishing returns, loot odds, and per-IP 2-conn cap", async (t) => {
  const { app, api } = await startTempGateway(t);
  const { rollServerLoot } = await import("../realm_sim.mjs");

  const u = await api("/api/auth/register", {
    method: "POST",
    body: { username: "eco_cap_user", password: "secret1234", email: "eco_cap@example.com" },
  });
  assert.equal(u.status, 201);
  await api("/api/auth/verify-otp", {
    method: "POST",
    token: u.json.token,
    body: { code: u.json.dev_otp },
  });
  const stRes = await api("/api/economy/state?server_id=sukhothai", { token: u.json.token });
  const charId = stRes.json.character.charId;

  // 1. Gather passes skillId and increments iron_ore
  const gRes = await api("/api/economy/gather", {
    method: "POST",
    token: u.json.token,
    body: { server_id: "sukhothai", char_id: charId, skillId: "mining" },
  });
  assert.equal(gRes.status, 200);
  assert.equal(gRes.json.gained.iron_ore, 2);
  assert.equal(gRes.json.materials.iron_ore, 2);

  // 2. NPC-sell material credits authoritative gold
  const goldBeforeSell = gRes.json.gold;
  const sellRes = await api("/api/economy/npc-sell", {
    method: "POST",
    token: u.json.token,
    body: { server_id: "sukhothai", char_id: charId, materialId: "iron_ore", qty: 1 },
  });
  assert.equal(sellRes.status, 200);
  assert.equal(sellRes.json.soldGold, 25);
  assert.equal(sellRes.json.gold, goldBeforeSell + 25);
  assert.equal(sellRes.json.materials.iron_ore, 1);

  // 3. Daily mob gold diminishing returns: >=60k -> 30%, >=120k -> 10%
  const c1 = await app.store.creditCombatReward({ accountKey: "eco_cap_user", serverId: "sukhothai", charId, gold: 60000, exp: 100 });
  const c2 = await app.store.creditCombatReward({ accountKey: "eco_cap_user", serverId: "sukhothai", charId, gold: 1000, exp: 100 });
  assert.equal(c2.gold - c1.gold, 300);
  const c3 = await app.store.creditCombatReward({ accountKey: "eco_cap_user", serverId: "sukhothai", charId, gold: 200000, exp: 100 });
  const c4 = await app.store.creditCombatReward({ accountKey: "eco_cap_user", serverId: "sukhothai", charId, gold: 1000, exp: 100 });
  assert.equal(c4.gold - c3.gold, 100);

  // 4. rollServerLoot tightened rates
  const mobLoot = rollServerLoot({ isBoss: false }, false, () => 0.05);
  assert.equal(mobLoot.bonusStones, 0);
  assert.equal(mobLoot.bonusAntiBreak, 0);
  const bossLootNoAnti = rollServerLoot({ isBoss: true, bossPhase: 3, kind: "yaksha_overlord" }, true, () => 0.10);
  assert.equal(bossLootNoAnti.bonusAntiBreak, 0);

  // 5. Per-IP 2-connection limit
  const ipDir = fs.mkdtempSync(path.join(os.tmpdir(), "tlo-gw-ip-"));
  const ipApp = createGatewayApp({
    dataDir: ipDir,
    port: 0,
    host: "127.0.0.1",
    adminKey: "test-admin-secret-key",
    exposeTestOtp: true,
    disableRateLimit: true,
    disableIpLimit: false,
    maxConnsPerIp: 2,
    spawnGodot: "0",
  });
  const { port: ipPort } = await ipApp.start();
  const wsList = [];
  t.after(async () => {
    for (const w of wsList) {
      try { w.close(); } catch {}
    }
    await ipApp.stop();
    try { fs.rmSync(ipDir, { recursive: true, force: true }); } catch {}
  });

  const openWs = () => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ipPort}/ws/realm`);
    wsList.push(ws);
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  await openWs();
  await openWs();

  const thirdErr = await new Promise((resolve, reject) => {
    const ws3 = new WebSocket(`ws://127.0.0.1:${ipPort}/ws/realm`);
    wsList.push(ws3);
    ws3.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === "error") resolve(m);
    });
    ws3.addEventListener("error", reject, { once: true });
    setTimeout(() => reject(new Error("timeout waiting for ip_connection_limit")), 3000);
  });
  assert.equal(thirdErr.code, "ip_connection_limit");
});
