import crypto from "node:crypto";

export function createMarketplaceService(store) {
  function getMedian7d(state, serverId, templateId, fallbackPrice) {
    const cutoff = Date.now() - 7 * 86400_000;
    const prices = state.listings
      .filter((l) => l.serverId === serverId && l.templateId === templateId && l.createdAt >= cutoff)
      .map((l) => l.priceGold)
      .sort((a, b) => a - b);
    if (prices.length < 3) return Math.max(100, Number(fallbackPrice || 100));
    const mid = Math.floor(prices.length / 2);
    return prices[mid];
  }

  return {
    async searchListings({ serverId = "sukhothai", slot = "", rarity = "", minPlus = 0, q = "" }) {
      const state = store.getStateRef();
      const needle = String(q || "").trim().toLowerCase();
      return state.listings
        .filter((l) => l.serverId === serverId && l.status === "active" && l.expiresAt > Date.now())
        .filter((l) => !slot || l.slot === slot)
        .filter((l) => !rarity || l.rarity === rarity)
        .filter((l) => l.enhanceLevel >= Number(minPlus || 0))
        .filter((l) => {
          if (!needle) return true;
          const it = state.items[l.itemUid];
          return String(it?.nameTh || l.templateId).toLowerCase().includes(needle);
        })
        .map((l) => ({
          ...l,
          item: state.items[l.itemUid] || null,
        }));
    },

    async listItem({
      accountKey,
      serverId = "sukhothai",
      charId,
      itemUid,
      priceGold,
      accountMeta = { authProvider: "password", emailVerified: false },
      idempotencyKey,
    }) {
      return store.withTransaction(
        ({ state, ensureEnt, ensureChar, isVip, appendLedger }) => {
          const ent = ensureEnt(accountKey, serverId);
          const ch = ensureChar(accountKey, serverId, charId);
          const vip = isVip(ent);

          const verified = accountMeta.authProvider === "google" || Boolean(accountMeta.emailVerified);
          if (!verified) {
            throw store.createError(403, "กรุณายืนยันบัญชี (Google OAuth หรือ Email OTP) ก่อนลงขายตลาดกลาง", "verify_required");
          }
          if (ch.level < 30 && !vip) {
            throw store.createError(403, "ต้องถึง Lv.30 (หรือมีสถานะ VIP) จึงจะลงขายในตลาดกลางได้", "level_gate");
          }

          const cleanPrice = Math.trunc(Number(priceGold || 0));
          if (!Number.isFinite(cleanPrice) || cleanPrice < 10 || cleanPrice > 999_999_999) {
            throw store.createError(400, "ราคาตั้งขายไม่ถูกต้อง (10 - 999,999,999G)");
          }

          const item = state.items[itemUid];
          if (!item || item.ownerCharId !== ch.charId || item.state !== "bag") {
            throw store.createError(404, "ต้องเป็นไอเทมในกระเป๋าที่ไม่ได้สวมใส่อยู่");
          }
          if (!item.tradable) {
            throw store.createError(400, "ไอเทมผูกมัดไม่สามารถวางขายในตลาดกลางได้");
          }
          if (item.locked) {
            throw store.createError(400, "ไอเทมถูกล็อกอยู่ กรุณาปลดล็อกก่อนตั้งขาย");
          }

          const maxSlots = vip ? 20 : 3;
          const activeCount = state.listings.filter(
            (l) => l.serverId === serverId && l.sellerAccountKey === accountKey && l.status === "active",
          ).length;
          if (activeCount >= maxSlots) {
            throw store.createError(400, `โควต้าตั้งขายเต็ม (${activeCount}/${maxSlots} ช่อง)`);
          }

          const depositGold = Math.max(1, Math.round(cleanPrice * 0.02));
          if (ch.gold < depositGold) {
            throw store.createError(400, `ต้องใช้ค่ามัดจำ 2% (${depositGold}G)`);
          }

          const median = getMedian7d(state, serverId, item.templateId, item.price * 4);
          let priceAnomaly = false;
          if (cleanPrice > median * 5 || cleanPrice < median * 0.2) {
            priceAnomaly = true;
            state.priceAlerts.unshift({
              id: crypto.randomBytes(6).toString("hex"),
              serverId,
              accountKey,
              charId: ch.charId,
              itemUid,
              templateId: item.templateId,
              priceGold: cleanPrice,
              medianGold: median,
              createdAt: new Date().toISOString(),
            });
            state.priceAlerts = state.priceAlerts.slice(0, 200);
          }

          ch.gold -= depositGold;
          item.state = "market";
          const listing = {
            id: `lst_${crypto.randomBytes(6).toString("hex")}`,
            serverId,
            sellerAccountKey: accountKey,
            sellerCharId: ch.charId,
            sellerName: ch.displayName,
            itemUid,
            templateId: item.templateId,
            slot: item.slot,
            rarity: item.rarity,
            enhanceLevel: item.enhanceLevel,
            priceGold: cleanPrice,
            depositGold,
            taxRate: vip ? 0.1 : 0.15,
            status: "active",
            buyerAccountKey: "",
            expiresAt: Date.now() + 48 * 3600_000,
            createdAt: Date.now(),
            soldAt: null,
          };
          state.listings.push(listing);

          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: ch.charId,
            reasonCode: "market_deposit",
            deltaGold: -depositGold,
            balanceAfterGold: ch.gold,
            meta: { listingId: listing.id, priceGold: cleanPrice, priceAnomaly },
          });

          return { ok: true, listing, gold: ch.gold, priceAnomaly };
        },
        { idempotencyKey },
      );
    },

    async buyListing({ accountKey, serverId = "sukhothai", charId, listingId, idempotencyKey }) {
      return store.withTransaction(
        ({ state, ensureEnt, ensureChar, isVip, appendLedger }) => {
          const listing = state.listings.find((l) => l.id === listingId && l.serverId === serverId);
          if (!listing) throw store.createError(404, "ไม่พบรายการสินค้า");
          if (listing.status !== "active") {
            throw store.createError(409, "สินค้านี้ถูกซื้อไปแล้วหรือหมดอายุ", "listing_unavailable");
          }
          if (listing.sellerAccountKey === accountKey) {
            throw store.createError(400, "ไม่สามารถซื้อสินค้าของตัวเองได้");
          }

          const buyer = ensureChar(accountKey, serverId, charId);
          if (buyer.gold < listing.priceGold) {
            throw store.createError(400, "ทองไม่เพียงพอ");
          }
          const item = state.items[listing.itemUid];
          if (!item || item.state !== "market") {
            throw store.createError(409, "สถานะไอเทมไม่พร้อมจำหน่าย");
          }

          // Deduct buyer gold
          buyer.gold -= listing.priceGold;
          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: buyer.charId,
            reasonCode: "market_buy",
            deltaGold: -listing.priceGold,
            balanceAfterGold: buyer.gold,
            meta: { listingId: listing.id, itemUid: item.uid },
          });

          // Transfer item ALWAYS TRADABLE to buyer bag (RO Classic)
          item.ownerCharId = buyer.charId;
          item.ownerAccountKey = accountKey;
          item.state = "bag";
          item.locked = false;

          // Calculate seller payout via Mailbox + refund deposit
          const sellerEnt = ensureEnt(listing.sellerAccountKey, serverId);
          const sellerTaxRate = isVip(sellerEnt) ? 0.1 : 0.15;
          const taxGold = Math.round(listing.priceGold * sellerTaxRate);
          const sellerProceeds = listing.priceGold - taxGold + listing.depositGold;

          listing.status = "sold";
          listing.buyerAccountKey = accountKey;
          listing.soldAt = Date.now();

          const mail = {
            id: `mail_${crypto.randomBytes(6).toString("hex")}`,
            serverId,
            recipientCharId: listing.sellerCharId,
            recipientAccountKey: listing.sellerAccountKey,
            senderName: "ตลาดเสรีกลางบ้านศิลา",
            subject: `ขาย ${item.nameTh} สำเร็จ!`,
            body: `ราคา ${listing.priceGold.toLocaleString()}G (หักภาษี ${Math.round(sellerTaxRate * 100)}% = ${taxGold.toLocaleString()}G + คืนมัดจำ ${listing.depositGold.toLocaleString()}G)`,
            goldAmount: sellerProceeds,
            itemUid: "",
            claimedAt: null,
            expiresAt: Date.now() + 14 * 86400_000,
            createdAt: Date.now(),
          };
          state.mailbox.push(mail);

          appendLedger({
            idempotencyKey: idempotencyKey ? `${idempotencyKey}_tax` : "",
            serverId,
            accountKey: listing.sellerAccountKey,
            charId: listing.sellerCharId,
            reasonCode: "market_tax_burn",
            deltaGold: -taxGold,
            balanceAfterGold: 0,
            meta: { listingId: listing.id, sellerProceeds, depositRefund: listing.depositGold },
          });

          return { ok: true, listing, item, buyerGold: buyer.gold, taxGold, sellerProceeds, sellerMailId: mail.id };
        },
        { idempotencyKey },
      );
    },

    async cancelListing({ accountKey, serverId = "sukhothai", charId, listingId, idempotencyKey }) {
      return store.withTransaction(
        ({ state, ensureChar }) => {
          const listing = state.listings.find((l) => l.id === listingId && l.serverId === serverId);
          if (!listing || listing.sellerAccountKey !== accountKey) throw store.createError(404, "ไม่พบรายการ");
          if (listing.status !== "active") throw store.createError(409, "ไม่สามารถยกเลิกรายการนี้ได้");
          ensureChar(accountKey, serverId, charId);
          const item = state.items[listing.itemUid];
          if (item && item.state === "market") {
            item.state = "bag";
          }
          listing.status = "cancelled"; // 2% deposit forfeited as sink
          return { ok: true, listing, item, depositForfeited: listing.depositGold };
        },
        { idempotencyKey },
      );
    },
  };
}
