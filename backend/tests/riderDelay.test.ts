import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TENANT_ID, SEED_OUTLETS } from "../src/data/seedCatalog.js";
import { KitchenEventLog } from "../src/services/kitchenEventLog.js";
import { OrderService } from "../src/services/orderService.js";
import { evaluateRiderDelay } from "../src/services/riderDelayService.js";

const PLACED = new Date("2026-12-30T14:00:00.000Z");

test("leaves orders ON_TIME when rider delay is <= 15 minutes", () => {
  const svc = new OrderService({ now: () => PLACED });
  const order = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }],
  });

  // promisedReadyAt = 14:15; check at 14:30 (exactly 15 min)
  const res = evaluateRiderDelay(order, new Date("2026-12-30T14:30:00.000Z"));
  assert.equal(res.newStatus, "ON_TIME");
  assert.equal(res.changed, false);
  assert.equal(order.items[0].reheatFlag, false);
});

test("marks hot items only as re-heat after 15 minutes (cold items excluded)", () => {
  const log = new KitchenEventLog({
    validOutlets: SEED_OUTLETS.map((o) => ({ id: o.id, tenantId: o.tenantId })),
  });
  const svc = new OrderService({ now: () => PLACED, eventLog: log });
  const order = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "ORDER_DESK",
    items: [
      { menuItemId: "item-bf-butter-chicken", qty: 1 }, // isHot = true
      { menuItemId: "item-bf-curd-rice", qty: 1 }, // isHot = false
    ],
  });

  // promisedReadyAt = 14:15; check at 14:31 (16 min late)
  const res = evaluateRiderDelay(order, new Date("2026-12-30T14:31:00.000Z"), log);
  assert.equal(res.newStatus, "REHEAT_DUE");
  assert.equal(res.changed, true);
  assert.equal(order.items[0].reheatFlag, true);
  assert.equal(order.items[1].reheatFlag, false);
  assert.equal(res.reheatedItemIds.length, 1);
});

test("escalates to Shift Lead after 30 minutes and ignores completed/cancelled orders", () => {
  const svc = new OrderService({ now: () => PLACED });
  const order = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }],
  });

  // promisedReadyAt = 14:15; check at 14:46 (31 min late)
  const esc = evaluateRiderDelay(order, new Date("2026-12-30T14:46:00.000Z"));
  assert.equal(esc.newStatus, "SHIFT_LEAD_ESCALATED");
  assert.equal(order.items[0].reheatFlag, true);

  svc.cancelOrder(DEFAULT_TENANT_ID, order.id, "GUEST");
  const afterCancel = evaluateRiderDelay(order, new Date("2026-12-30T15:30:00.000Z"));
  assert.equal(afterCancel.changed, false);
});
