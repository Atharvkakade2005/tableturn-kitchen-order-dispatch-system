import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TENANT_ID } from "../src/data/seedCatalog.js";
import { OrderService } from "../src/services/orderService.js";
import { AppError, OrderChannel } from "../src/types/order.js";

const FIXED_NOW = new Date("2026-12-24T09:00:00.000Z");

test("creates orders across COUNTER, CAPTAIN, TABLE_QR, and ORDER_DESK with server-side totals", () => {
  const svc = new OrderService({ now: () => FIXED_NOW });
  const channels: OrderChannel[] = ["COUNTER", "CAPTAIN", "TABLE_QR", "ORDER_DESK"];

  for (const channel of channels) {
    const order = svc.createOrder({
      tenantId: DEFAULT_TENANT_ID,
      outletId: "outlet-hsr",
      brandId: "brand-bowlful",
      channel,
      tableCode: channel === "TABLE_QR" ? "T-07" : undefined,
      captainName: channel === "CAPTAIN" ? "Ramesh" : undefined,
      items: [
        {
          menuItemId: "item-bf-butter-chicken",
          qty: 2,
          portionCode: "LRG", // 249 + 60 = 309
          choiceIds: ["ch-extra-roti"], // +25 = 334 each -> 668 total
        },
      ],
    });

    assert.equal(order.channel, channel);
    assert.equal(order.brandId, "brand-bowlful");
    assert.equal(order.items[0].brandId, "brand-bowlful");
    assert.equal(order.subtotalPaise, 66800);
    assert.equal(order.totalPaise, 66800);
    assert.equal(order.gstIncludedPaise, Math.round(66800 - 66800 / 1.05));
    assert.match(order.maskedHandoverCode, /^\*\*\d{2}$/);
    assert.equal(order.promisedReadyAt, "2026-12-24T09:15:00.000Z");
  }
});

test("ignores tampered client price/total fields and uses outlet-specific server price", () => {
  const svc = new OrderService({ now: () => FIXED_NOW });
  const tampered = {
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-wf", // Whitefield override: 25900 paise
    brandId: "brand-bowlful",
    channel: "COUNTER" as const,
    totalPaise: 100,
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1, unitPricePaise: 100 }],
  };

  const order = svc.createOrder(tampered);
  assert.equal(order.items[0].unitPricePaise, 25900);
  assert.equal(order.totalPaise, 25900);
});

test("TABLE_QR requires tableCode", () => {
  const svc = new OrderService();
  assert.throws(
    () =>
      svc.createOrder({
        tenantId: DEFAULT_TENANT_ID,
        outletId: "outlet-hsr",
        brandId: "brand-bowlful",
        channel: "TABLE_QR",
        items: [{ menuItemId: "item-bf-curd-rice", qty: 1 }],
      }),
    (err: unknown) => err instanceof AppError && err.statusCode === 400 && err.code === "TABLE_CODE_REQUIRED"
  );
});

test("keeps sold-out status per kitchen (HSR out of biryani while Whitefield accepts it)", () => {
  const svc = new OrderService();
  svc.setBaseSoldOut(DEFAULT_TENANT_ID, "outlet-hsr", "base-chicken-biryani", true);

  assert.throws(
    () =>
      svc.createOrder({
        tenantId: DEFAULT_TENANT_ID,
        outletId: "outlet-hsr",
        brandId: "brand-bowlful",
        channel: "ORDER_DESK",
        items: [{ menuItemId: "item-bf-chicken-biryani", qty: 1 }],
      }),
    (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === "BASE_SOLD_OUT"
  );

  const wfOrder = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-wf",
    brandId: "brand-bowlful",
    channel: "ORDER_DESK",
    items: [{ menuItemId: "item-bf-chicken-biryani", qty: 1 }],
  });
  assert.equal(wfOrder.totalPaise, 26900);
});

test("returns 404 for cross-tenant isolation", () => {
  const svc = new OrderService();
  const created = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-desidabba",
    channel: "COUNTER",
    items: [{ menuItemId: "item-dd-veg-mini-thali", qty: 1 }],
  });

  assert.throws(
    () => svc.getOrder("other-company", created.id),
    (err: unknown) => err instanceof AppError && err.statusCode === 404
  );
});

test("deduplicates app orders and uses app pricing tier", () => {
  const svc = new OrderService();
  const first = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-wrapstreet",
    channel: "APP_1",
    appOrderNumber: "SW-88213",
    items: [{ menuItemId: "item-ws-bc-wrap", qty: 2 }],
  });
  assert.equal(first.pricingTier, "APP");
  assert.equal(first.totalPaise, 39800);

  assert.throws(
    () =>
      svc.createOrder({
        tenantId: DEFAULT_TENANT_ID,
        outletId: "outlet-hsr",
        brandId: "brand-wrapstreet",
        channel: "APP_1",
        appOrderNumber: "SW-88213",
        items: [{ menuItemId: "item-ws-bc-wrap", qty: 1 }],
      }),
    (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === "DUPLICATE_APP_ORDER"
  );
});

test("enforces cancellation reason enum and requires note for OTHER", () => {
  const svc = new OrderService();
  const order = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-paneer-makhani", qty: 1 }],
  });

  assert.throws(
    () => svc.cancelOrder(DEFAULT_TENANT_ID, order.id, "OTHER"),
    (err: unknown) => err instanceof AppError && err.statusCode === 400
  );

  const cancelled = svc.cancelOrder(DEFAULT_TENANT_ID, order.id, "GUEST");
  assert.equal(cancelled.status, "CANCELLED");
});
