import crypto from "node:crypto";

export function createDirectTradeService(store) {
  return {
    async createTrade({ serverId = "sukhothai", initiatorAccountKey, initiatorCharId, partnerAccountKey, partnerCharId }) {
      return store.withTransaction(({ state, ensureChar }) => {
        ensureChar(initiatorAccountKey, serverId, initiatorCharId);
        ensureChar(partnerAccountKey, serverId, partnerCharId);
        if (initiatorCharId === partnerCharId) {
          throw store.createError(400, "ไม่สามารถแลกเปลี่ยนกับตัวเองได้");
        }
        const id = `tr_${crypto.randomBytes(6).toString("hex")}`;
        const trade = {
          id,
          serverId,
          initiatorAccountKey,
          initiatorCharId,
          partnerAccountKey,
          partnerCharId,
          initiatorGold: 0,
          partnerGold: 0,
          initiatorItems: [],
          partnerItems: [],
          initiatorLocked: false,
          partnerLocked: false,
          initiatorConfirmed: false,
          partnerConfirmed: false,
          status: "open",
          expiresAt: Date.now() + 60_000,
          createdAt: Date.now(),
        };
        state.trades[id] = trade;
        return { ok: true, trade };
      });
    },

    async setOffer({ accountKey, tradeId, gold = 0, itemUids = [] }) {
      return store.withTransaction(({ state }) => {
        const trade = state.trades[tradeId];
        if (!trade || trade.status !== "open") throw store.createError(404, "ไม่พบห้องแลกเปลี่ยนที่เปิดอยู่");
        const isInitiator = trade.initiatorAccountKey === accountKey;
        const isPartner = trade.partnerAccountKey === accountKey;
        if (!isInitiator && !isPartner) throw store.createError(403, "ไม่มีสิทธิ์ในรายการแลกเปลี่ยนนี้");

        const myCharId = isInitiator ? trade.initiatorCharId : trade.partnerCharId;
        const myChar = state.characters[myCharId];
        const cleanGold = Math.max(0, Math.trunc(Number(gold || 0)));
        if (myChar.gold < cleanGold) throw store.createError(400, "ทองไม่เพียงพอ");

        // Release previously escrowed items from my side before re-binding
        const prevItems = isInitiator ? trade.initiatorItems : trade.partnerItems;
        for (const uid of prevItems) {
          if (state.items[uid] && state.items[uid].state === "escrow") {
            state.items[uid].state = "bag";
          }
        }

        const boundUids = [];
        for (const uid of Array.isArray(itemUids) ? itemUids.slice(0, 6) : []) {
          const it = state.items[uid];
          if (!it || it.ownerCharId !== myCharId || it.state !== "bag") {
            throw store.createError(400, "ไอเทมที่เสนอไม่อยู่ในกระเป๋า");
          }
          if (!it.tradable || it.locked) {
            throw store.createError(400, "ไอเทมผูกมัดหรือล็อกอยู่ไม่สามารถแลกเปลี่ยนได้");
          }
          it.state = "escrow";
          boundUids.push(uid);
        }

        if (isInitiator) {
          trade.initiatorGold = cleanGold;
          trade.initiatorItems = boundUids;
        } else {
          trade.partnerGold = cleanGold;
          trade.partnerItems = boundUids;
        }
        // Reset locks & confirmations on offer mutation
        trade.initiatorLocked = false;
        trade.partnerLocked = false;
        trade.initiatorConfirmed = false;
        trade.partnerConfirmed = false;
        return { ok: true, trade };
      });
    },

    async lockTrade({ accountKey, tradeId }) {
      return store.withTransaction(({ state }) => {
        const trade = state.trades[tradeId];
        if (!trade || trade.status !== "open") throw store.createError(404, "ไม่พบรายการแลกเปลี่ยน");
        if (trade.initiatorAccountKey === accountKey) trade.initiatorLocked = true;
        else if (trade.partnerAccountKey === accountKey) trade.partnerLocked = true;
        else throw store.createError(403, "ไม่มีสิทธิ์");
        return { ok: true, trade };
      });
    },

    async confirmTrade({ accountKey, tradeId, idempotencyKey }) {
      return store.withTransaction(
        ({ state, appendLedger }) => {
          const trade = state.trades[tradeId];
          if (!trade || trade.status !== "open") throw store.createError(404, "ไม่พบรายการแลกเปลี่ยน");
          if (!trade.initiatorLocked || !trade.partnerLocked) {
            throw store.createError(400, "ทั้งสองฝ่ายต้องกดล็อกข้อเสนอก่อนยืนยัน");
          }
          if (trade.initiatorAccountKey === accountKey) trade.initiatorConfirmed = true;
          else if (trade.partnerAccountKey === accountKey) trade.partnerConfirmed = true;
          else throw store.createError(403, "ไม่มีสิทธิ์");

          if (!trade.initiatorConfirmed || !trade.partnerConfirmed) {
            return { ok: true, completed: false, trade };
          }

          const initChar = state.characters[trade.initiatorCharId];
          const partChar = state.characters[trade.partnerCharId];
          if (initChar.gold < trade.initiatorGold || partChar.gold < trade.partnerGold) {
            throw store.createError(400, "ยอดทองไม่เพียงพอสำหรับการแลกเปลี่ยน");
          }

          // Atomic 5% trade tax burn on transferred gold
          const initTax = Math.round(trade.initiatorGold * 0.05);
          const partTax = Math.round(trade.partnerGold * 0.05);
          initChar.gold = initChar.gold - trade.initiatorGold + (trade.partnerGold - partTax);
          partChar.gold = partChar.gold - trade.partnerGold + (trade.initiatorGold - initTax);

          for (const uid of trade.initiatorItems) {
            const it = state.items[uid];
            if (!it || it.state !== "escrow") throw store.createError(409, "Escrow item missing");
            it.ownerCharId = partChar.charId;
            it.ownerAccountKey = partChar.accountKey;
            it.state = "bag";
          }
          for (const uid of trade.partnerItems) {
            const it = state.items[uid];
            if (!it || it.state !== "escrow") throw store.createError(409, "Escrow item missing");
            it.ownerCharId = initChar.charId;
            it.ownerAccountKey = initChar.accountKey;
            it.state = "bag";
          }

          trade.status = "completed";
          const totalTax = initTax + partTax;
          if (totalTax > 0) {
            appendLedger({
              idempotencyKey,
              serverId: trade.serverId,
              accountKey: initChar.accountKey,
              charId: initChar.charId,
              reasonCode: "direct_trade_tax",
              deltaGold: -totalTax,
              balanceAfterGold: initChar.gold,
              meta: { tradeId: trade.id, initTax, partTax },
            });
          }

          return { ok: true, completed: true, trade, totalTax, initiatorGoldAfter: initChar.gold, partnerGoldAfter: partChar.gold };
        },
        { idempotencyKey },
      );
    },

    async cancelTrade({ accountKey, tradeId }) {
      return store.withTransaction(({ state }) => {
        const trade = state.trades[tradeId];
        if (!trade || trade.status !== "open") throw store.createError(404, "ไม่พบรายการแลกเปลี่ยน");
        if (trade.initiatorAccountKey !== accountKey && trade.partnerAccountKey !== accountKey) {
          throw store.createError(403, "ไม่มีสิทธิ์");
        }
        for (const uid of [...trade.initiatorItems, ...trade.partnerItems]) {
          if (state.items[uid] && state.items[uid].state === "escrow") {
            state.items[uid].state = "bag";
          }
        }
        trade.status = "cancelled";
        return { ok: true, trade };
      });
    },
  };
}
