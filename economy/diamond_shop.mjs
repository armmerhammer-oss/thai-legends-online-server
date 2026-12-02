import crypto from "node:crypto";

export const DIAMOND_SHOP_ITEMS = [
  { id: "vip_ticket_30d", nameTh: "ตั๋ว VIP ปิดผนึก 30 วัน (เทรดได้)", diamondCost: 300, kind: "consumable", field: "vipTickets", amount: 1 },
  { id: "anti_break_talisman", nameTh: "ยันต์กันแตก (+6..+12) ×1", diamondCost: 60, kind: "consumable", field: "antiBreakTalismans", amount: 1 },
  { id: "option_lock_scroll", nameTh: "ใบล็อกออฟชั่น ×1", diamondCost: 50, kind: "consumable", field: "optionLockScrolls", amount: 1 },
  { id: "reset_build_scroll_tradable", nameTh: "ใบรีเซ็ตสเตตัสและอาคม ×1", diamondCost: 120, kind: "consumable", field: "resetBuildScrolls", amount: 1 },
  { id: "world_megaphone_pack", nameTh: "โข่งยุทธภพ ×5", diamondCost: 45, kind: "consumable", field: "worldMegaphones", amount: 5 },
  { id: "fashion_garuda_cloak", nameTh: "ผ้าคลุมพญาครุฑสุวรรณ (แฟชั่นเทรดได้)", diamondCost: 250, kind: "equipment", templateId: "boot_garuda_wing", gradeColor: 3 },
];

export function createDiamondShopService(store) {
  return {
    listCatalog() {
      return DIAMOND_SHOP_ITEMS;
    },

    async buy({ accountKey, serverId = "sukhothai", charId, productId, qty = 1, idempotencyKey }) {
      return store.withTransaction(
        ({ state, ensureEnt, ensureChar, appendLedger }) => {
          const def = DIAMOND_SHOP_ITEMS.find((p) => p.id === productId);
          if (!def) throw store.createError(404, "ไม่พบสินค้าในร้านเพชร");
          const count = Math.max(1, Math.min(20, Math.trunc(Number(qty || 1))));
          const totalCost = def.diamondCost * count;
          const ent = ensureEnt(accountKey, serverId);
          const ch = ensureChar(accountKey, serverId, charId);

          if (ent.diamonds < totalCost) {
            throw store.createError(400, "เพชรไม่เพียงพอ");
          }
          ent.diamonds -= totalCost;

          let mintedItem = null;
          if (def.kind === "equipment") {
            const uid = `it_${crypto.randomBytes(6).toString("hex")}`;
            mintedItem = {
              uid,
              ownerCharId: ch.charId,
              ownerAccountKey: accountKey,
              serverId,
              templateId: def.templateId,
              nameTh: def.nameTh,
              slot: "boots",
              rarity: "epic",
              gradeColor: def.gradeColor,
              enhanceLevel: 0,
              atkBonus: 12,
              defBonus: 12,
              hpBonus: 110,
              mpBonus: 40,
              critBonus: 0.05,
              moveBonus: 0.14,
              options: [],
              tradable: true,
              locked: false,
              minLevel: 1,
              price: 1500,
              state: "bag",
            };
            state.items[uid] = mintedItem;
          } else {
            ch.consumables[def.field] = (ch.consumables[def.field] || 0) + def.amount * count;
          }

          appendLedger({
            idempotencyKey,
            serverId,
            accountKey,
            charId: ch.charId,
            reasonCode: `diamond_buy_${def.id}`,
            deltaGold: 0,
            deltaDiamonds: -totalCost,
            balanceAfterGold: ch.gold,
            meta: { qty: count },
          });

          return { ok: true, diamonds: ent.diamonds, consumables: ch.consumables, mintedItem };
        },
        { idempotencyKey },
      );
    },

    async redeemVipTicket({ accountKey, serverId = "sukhothai", charId, idempotencyKey }) {
      return store.withTransaction(({ ensureEnt, ensureChar }) => {
        const ent = ensureEnt(accountKey, serverId);
        const ch = ensureChar(accountKey, serverId, charId);
        if ((ch.consumables.vipTickets || 0) < 1) {
          throw store.createError(400, "ไม่มีตั๋ว VIP ในกระเป๋า");
        }
        ch.consumables.vipTickets -= 1;
        const base = Math.max(Date.now(), Number(ent.vipExpiresAt || 0));
        ent.vipExpiresAt = base + 30 * 86400_000;
        return { ok: true, isVip: true, vipExpiresAt: ent.vipExpiresAt };
      }, { idempotencyKey });
    },
  };
}
