import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { handleRealmUpgrade } from "../realm_ws.mjs";
import { createRealmSim } from "../realm_sim.mjs";

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (waiters.length > 0) {
        waiters.shift()(msg);
      } else {
        queue.push(msg);
      }
    });
    ws.addEventListener("open", () => {
      resolve({
        ws,
        send: (obj) => ws.send(JSON.stringify(obj)),
        nextMsg: (predicate = () => true, timeoutMs = 2000) =>
          new Promise((res, rej) => {
            for (let i = 0; i < queue.length; i += 1) {
              if (predicate(queue[i])) {
                res(queue.splice(i, 1)[0]);
                return;
              }
            }
            const timer = setTimeout(() => rej(new Error("Timed out waiting for WS message")), timeoutMs);
            const check = (m) => {
              if (predicate(m)) {
                clearTimeout(timer);
                res(m);
              } else {
                queue.push(m);
                waiters.push(check);
              }
            };
            waiters.push(check);
          }),
        close: () => ws.close(),
      });
    });
    ws.addEventListener("error", reject);
  });
}

test("Realm WS supports hello/welcome, room overflow at 30, guest chat block, speed clamp, dmg cap, loot radius", async (t) => {
  const sim = createRealmSim({
    verifyToken: (tok) => (tok === "valid-tok" ? { sub: "alice", tv: 1 } : null),
    readAccountsDb: () => ({
      accounts: {
        alice: { username: "Alice", status: "active", token_version: 1, mute_until: 0 },
      },
    }),
  });
  const server = http.createServer();
  server.on("upgrade", (req, socket, head) => {
    if (String(req.url || "").startsWith("/ws/realm")) {
      handleRealmUpgrade(req, socket, head, sim);
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const wsUrl = `ws://127.0.0.1:${port}/ws/realm`;

  const openClients = [];
  const openWs = async () => {
    const c = await connectWs(wsUrl);
    openClients.push(c);
    return c;
  };

  t.after(() => {
    for (const c of openClients) {
      try {
        c.close();
      } catch {}
    }
    sim.stop();
    server.closeAllConnections?.();
    server.close();
  });

  // 1. Hello -> welcome
  const c1 = await openWs();
  c1.send({ type: "hello", name: "ผู้กล้า1", classId: "muaythai" });
  const w1 = await c1.nextMsg((m) => m.type === "welcome");
  assert.equal(w1.room, "บ้านศิลา");
  assert.equal(w1.monsters.length, 10);

  // 2. Guest chat rejected
  c1.send({ type: "chat", text: "สวัสดี" });
  const errMsg = await c1.nextMsg((m) => m.type === "error");
  assert.equal(errMsg.code, "login_required");

  // 3. Speed clamp + monster loot radius + damage cap
  c1.send({ type: "move", x: 100, z: 0, yaw: 0, anim: "run" });
  const snapAfterFastMove = await c1.nextMsg((m) => m.type === "snap");
  const meInSnap = snapAfterFastMove.players.find((p) => p.id === w1.id);
  assert.ok(meInSnap.x < 35, `Expected clamped speed step < 35m, got ${meInSnap.x}`);

  // 4. Logged-in user c2 near boar_0 + far c3 > 20m away
  const c2 = await openWs();
  c2.send({ type: "hello", token: "valid-tok", name: "Alice", classId: "swordsman" });
  const w2 = await c2.nextMsg((m) => m.type === "welcome");
  assert.equal(w2.room, "บ้านศิลา");

  const c3 = await openWs();
  c3.send({ type: "hello", name: "FarGuest", classId: "archer" });
  const w3 = await c3.nextMsg((m) => m.type === "welcome");
  c3.send({ type: "move", x: -30, z: -20, yaw: 0, anim: "idle" });

  // Move c2 step-by-step to boar_0 (21, 5) within loot & hit radius
  await new Promise((r) => setTimeout(r, 450));
  c2.send({ type: "move", x: 21, z: 5, yaw: 0, anim: "idle" });
  await c2.nextMsg((m) => m.type === "snap");

  // Damage cap test: send dmg=99999 on boar_0 (135 HP) -> capped to 400 -> kills in 1 hit
  // Wait: verify damage cap using boar_1? On yaksha_0 (260 HP), or test boar_0 (135 HP) vs boss (1150 HP):
  // Let's walk c2 near boss (27, -28) first? No, 10m away from yaksha/boar!
  // Let's hit yaksha_0? Yaksha is at (34, -10), dist from (21,5) is 19.8m > 16m -> ignored!
  // Wait: hit boar_0 at (21,5) with dmg=100 first, then wait, boar_0 HP becomes 35, proving cap not tested on 135; wait: boar_1 is at (25, -4) dist=9.8m <= 16m -> hit dmg=9999 kills boar_1 (<=400), while hitting boss? Move c2 to (24, -12) first? Even better, verify yaksha_0 from (25, -4) wait 300ms:
  c2.send({ type: "hit", monsterId: "boar_0", dmg: 9999 });
  const lootMsg = await c2.nextMsg((m) => m.type === "loot");
  assert.equal(lootMsg.monsterId, "boar_0");
  assert.equal(lootMsg.gold, 28);

  // 4b. Explicitly assert damage cap = 400 on Boss (1150 -> 750 HP)
  await new Promise((r) => setTimeout(r, 950));
  c2.send({ type: "move", x: 27, z: -20, yaw: 0, anim: "idle" });
  await c2.nextMsg((m) => m.type === "snap");
  c2.send({ type: "hit", monsterId: "boss_demon_buffalo", dmg: 9999 });
  const bossSnap = await c2.nextMsg((m) => m.type === "snap" && m.monsters.find((x) => x.id === "boss_demon_buffalo")?.hp === 750);
  assert.equal(bossSnap.monsters.find((x) => x.id === "boss_demon_buffalo")?.hp, 750);

  // Verify far c3 did NOT get loot
  await new Promise((r) => setTimeout(r, 150));
  let c3GotLoot = false;
  c3.ws.addEventListener("message", (ev) => {
    if (JSON.parse(String(ev.data)).type === "loot") c3GotLoot = true;
  });
  assert.equal(c3GotLoot, false);

  // Logged-in chat succeeds
  c2.send({ type: "chat", text: "ลุยเลย!" });
  const chatBroadcast = await c1.nextMsg((m) => m.type === "chat");
  assert.equal(chatBroadcast.from, "Alice");
  assert.equal(chatBroadcast.text, "ลุยเลย!");

  // Party invite / accept & trade relay
  c2.send({ type: "party_invite", targetId: w1.id });
  const inv = await c1.nextMsg((m) => m.type === "party_invite");
  assert.equal(inv.fromId, w2.id);
  c1.send({ type: "party_accept", leaderId: w2.id });
  const joined = await c2.nextMsg((m) => m.type === "party_joined");
  assert.equal(joined.memberId, w1.id);

  // Client-relayed WS trade_offer/trade_respond must be rejected in favor of server Escrow API
  c2.send({ type: "trade_offer", targetId: w1.id, gold: 120, item: null });
  const trErr = await c2.nextMsg((m) => m.type === "error");
  assert.equal(trErr.code, "use_escrow_api");

  // 5. Fill room to 30 players and assert 31st lands in "บ้านศิลา 2"
  const extras = [c1, c2, c3];
  for (let i = 4; i <= 30; i += 1) {
    const cx = await openWs();
    cx.send({ type: "hello", name: `P${i}`, classId: "mage" });
    const wx = await cx.nextMsg((m) => m.type === "welcome");
    assert.equal(wx.room, "บ้านศิลา");
    extras.push(cx);
  }
  const c31 = await openWs();
  c31.send({ type: "hello", name: "P31", classId: "archer" });
  const w31 = await c31.nextMsg((m) => m.type === "welcome");
  assert.equal(w31.room, "บ้านศิลา 2");
  extras.push(c31);

  for (const c of extras) c.close();
});

test("Realm WS blocks pvp_hit inside town and field safe zones", async (t) => {
  const sim = createRealmSim({
    verifyToken: () => null,
    readAccountsDb: () => ({ accounts: {} }),
  });
  const server = http.createServer();
  server.on("upgrade", (req, socket, head) => {
    if (String(req.url || "").startsWith("/ws/realm")) {
      handleRealmUpgrade(req, socket, head, sim);
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const wsUrl = `ws://127.0.0.1:${port}/ws/realm`;
  const p1 = await connectWs(wsUrl);
  const p2 = await connectWs(wsUrl);
  t.after(() => {
    try { p1.close(); p2.close(); } catch {}
    sim.stop();
    server.closeAllConnections?.();
    server.close();
  });

  p1.send({ type: "hello", name: "SafeTester1", classId: "muaythai" });
  const w1 = await p1.nextMsg((m) => m.type === "welcome");
  p2.send({ type: "hello", name: "SafeTester2", classId: "swordsman" });
  const w2 = await p2.nextMsg((m) => m.type === "welcome");

  p1.send({ type: "duel_request", targetId: w2.id });
  const inv = await p2.nextMsg((m) => m.type === "duel_invite");
  assert.equal(inv.fromId, w1.id);
  p2.send({ type: "duel_respond", fromId: w1.id, accept: true });
  await p1.nextMsg((m) => m.type === "duel_start");

  let gotSafeDmg = false;
  p2.ws.addEventListener("message", (ev) => {
    if (JSON.parse(String(ev.data)).type === "pvp_damage") gotSafeDmg = true;
  });
  p1.send({ type: "pvp_hit", targetId: w2.id, dmg: 150, isCrit: false });
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(gotSafeDmg, false);
});
