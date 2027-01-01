import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TENANT_ID } from "../src/data/seedCatalog.js";
import { buildDayReport } from "../src/services/dayReportService.js";
import { OrderService } from "../src/services/orderService.js";
import { evaluateRiderDelay } from "../src/services/riderDelayService.js";
import { AppError } from "../src/types/order.js";

const DAY_TIME = new Date("2027-01-01T12:00:00.000Z");

test("builds per-brand daily summary with sales by source, cancellations, and late orders", () => {
  const svc = new OrderService({ now: () => DAY_TIME });

  const o1 = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }], // 24900
  });
  svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "APP_1",
    appOrderNumber: "SW-101",
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }], // 26100
  });
  svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-wrapstreet",
    channel: "TABLE_QR",
    tableCode: "T-02",
    items: [{ menuItemId: "item-ws-bc-wrap", qty: 2 }], // 37800
  });
  const cancelled = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-wrapstreet",
    channel: "ORDER_DESK",
    items: [{ menuItemId: "item-ws-bc-wrap", qty: 1 }],
  });
  svc.cancelOrder(DEFAULT_TENANT_ID, cancelled.id, "GUEST");

  // Mark o1 as late (>15 min past promisedReadyAt 12:15)
  evaluateRiderDelay(o1, new Date("2027-01-01T12:35:00.000Z"));

  const report = buildDayReport(svc, DEFAULT_TENANT_ID, "outlet-hsr", "2027-01-01");
  assert.equal(report.totals.orderCount, 3);
  assert.equal(report.totals.cancelledCount, 1);
  assert.equal(report.totals.lateOrdersCount, 1);
  assert.equal(report.totals.totalSalesPaise, 24900 + 26100 + 37800);
  assert.equal(report.totals.salesByChannelPaise.COUNTER, 24900);
  assert.equal(report.totals.salesByChannelPaise.APP_1, 26100);
  assert.equal(report.totals.salesByChannelPaise.TABLE_QR, 37800);

  const bowlful = report.brands.find((b) => b.brandId === "brand-bowlful");
  assert.equal(bowlful?.orderCount, 2);
  assert.equal(bowlful?.lateOrdersCount, 1);
  assert.equal(bowlful?.avgPromisedPrepMinutes, 15);

  const wrapstreet = report.brands.find((b) => b.brandId === "brand-wrapstreet");
  assert.equal(wrapstreet?.orderCount, 1);
  assert.equal(wrapstreet?.cancelledCount, 1);
});

test("rejects invalid date format and returns 404 for cross-tenant outlet", () => {
  const svc = new OrderService({ now: () => DAY_TIME });
  assert.throws(
    () => buildDayReport(svc, DEFAULT_TENANT_ID, "outlet-hsr", "01-01-2027"),
    (err: unknown) => err instanceof AppError && err.statusCode === 400
  );
  assert.throws(
    () => buildDayReport(svc, "other-company", "outlet-hsr", "2027-01-01"),
    (err: unknown) => err instanceof AppError && err.statusCode === 404
  );
});
