import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TENANT_ID } from "../src/data/seedCatalog.js";
import { buildDayReport, buildGroupDayReport } from "../src/services/dayReportService.js";
import { OrderService } from "../src/services/orderService.js";
import { AppError } from "../src/types/order.js";

const DAY_TIME = new Date("2027-01-01T18:00:00.000Z");

test("builds group daily summary combining HSR Layout and Whitefield", () => {
  const svc = new OrderService({ now: () => DAY_TIME });

  svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }], // 24900
  });
  svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-wf",
    brandId: "brand-bowlful",
    channel: "ORDER_DESK",
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }], // 25900 (WF override)
  });

  const group = buildGroupDayReport(svc, DEFAULT_TENANT_ID, "2027-01-01");
  assert.equal(group.outlets.length, 2);
  assert.equal(group.totals.orderCount, 2);
  assert.equal(group.totals.totalSalesPaise, 24900 + 25900);
  assert.equal(group.totals.salesByChannelPaise.COUNTER, 24900);
  assert.equal(group.totals.salesByChannelPaise.ORDER_DESK, 25900);
  assert.equal(group.allOutletsClosed, false);
});

test("closed day cannot change: blocks new orders and cancellations with 409 DAY_CLOSED", () => {
  const svc = new OrderService({ now: () => DAY_TIME });
  const order = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-curd-rice", qty: 1 }],
  });

  const beforeClose = buildDayReport(svc, DEFAULT_TENANT_ID, "outlet-hsr", "2027-01-01");
  assert.equal(beforeClose.isClosed, false);

  const closed = svc.closeDay(DEFAULT_TENANT_ID, "outlet-hsr", "2027-01-01", "Ananya Rao");
  assert.equal(closed.isClosed, true);
  assert.equal(closed.alreadyClosed, false);

  // Re-closing the same day is idempotent.
  const reclosed = svc.closeDay(DEFAULT_TENANT_ID, "outlet-hsr", "2027-01-01", "Ananya Rao");
  assert.equal(reclosed.alreadyClosed, true);

  // New order on closed HSR day must fail with 409 DAY_CLOSED.
  assert.throws(
    () =>
      svc.createOrder({
        tenantId: DEFAULT_TENANT_ID,
        outletId: "outlet-hsr",
        brandId: "brand-bowlful",
        channel: "COUNTER",
        items: [{ menuItemId: "item-bf-curd-rice", qty: 1 }],
      }),
    (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === "DAY_CLOSED"
  );

  // Cancelling an existing order on closed HSR day must fail with 409 DAY_CLOSED.
  assert.throws(
    () => svc.cancelOrder(DEFAULT_TENANT_ID, order.id, "GUEST"),
    (err: unknown) => err instanceof AppError && err.statusCode === 409 && err.code === "DAY_CLOSED"
  );

  // Whitefield (still open) continues accepting orders unaffected.
  const wf = svc.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-wf",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-curd-rice", qty: 1 }],
  });
  assert.equal(wf.outletId, "outlet-wf");

  // Snapshot total remains immutable.
  const afterClose = buildDayReport(svc, DEFAULT_TENANT_ID, "outlet-hsr", "2027-01-01");
  assert.equal(afterClose.isClosed, true);
  assert.equal(afterClose.totals.orderCount, 1);
  assert.equal(afterClose.totals.totalSalesPaise, beforeClose.totals.totalSalesPaise);
});

test("closeDay enforces cross-tenant 404 isolation", () => {
  const svc = new OrderService({ now: () => DAY_TIME });
  assert.throws(
    () => svc.closeDay("other-company", "outlet-hsr", "2027-01-01"),
    (err: unknown) => err instanceof AppError && err.statusCode === 404
  );
});
