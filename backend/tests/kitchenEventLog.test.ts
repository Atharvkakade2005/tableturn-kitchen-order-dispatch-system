import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TENANT_ID, SEED_OUTLETS } from "../src/data/seedCatalog.js";
import { KitchenEventLog } from "../src/services/kitchenEventLog.js";
import { OrderService } from "../src/services/orderService.js";
import { AppError } from "../src/types/order.js";

function createLog(now = new Date("2026-12-26T08:00:00.000Z"), maxEventsPerOutlet = 5000) {
  let current = now;
  const log = new KitchenEventLog({
    validOutlets: SEED_OUTLETS.map((o) => ({ id: o.id, tenantId: o.tenantId })),
    maxEventsPerOutlet,
    staleAfterMs: 10_000,
    disconnectedAfterMs: 30_000,
    now: () => current,
  });
  return { log, advanceMs: (ms: number) => { current = new Date(current.getTime() + ms); } };
}

test("recovers only missed events in ascending seq order and includes broadcasts", () => {
  const { log } = createLog();
  log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: "curry", type: "TASK_CREATED", entityId: "t1", payload: { qty: 1 } });
  log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: "wok", type: "TASK_CREATED", entityId: "t2", payload: { qty: 2 } });
  log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: "curry", type: "TASK_READY", entityId: "t1", payload: {} });
  log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: null, type: "BASE_SOLD_OUT", entityId: "base-biryani", payload: { soldOut: true } });

  const catchUp = log.getMissedEvents({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    stationId: "curry",
    sinceSeq: 1,
  });

  assert.equal(catchUp.latestSeq, 4);
  assert.equal(catchUp.needsFullResync, false);
  assert.equal(catchUp.hasMore, false);
  // Expect seq 3 (curry) and seq 4 (kitchen broadcast), skipping seq 2 (wok) and seq 1 (already seen).
  assert.deepEqual(catchUp.events.map((e) => e.seq), [3, 4]);
});

test("supports paginated catch-up with hasMore without dropping tickets", () => {
  const { log } = createLog();
  for (let i = 1; i <= 5; i += 1) {
    log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: "curry", type: "TASK_CREATED", entityId: `t${i}`, payload: {} });
  }

  const page1 = log.getMissedEvents({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", sinceSeq: 0, limit: 2 });
  assert.equal(page1.hasMore, true);
  assert.deepEqual(page1.events.map((e) => e.seq), [1, 2]);

  const page2 = log.getMissedEvents({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", sinceSeq: 2, limit: 2 });
  assert.equal(page2.hasMore, true);
  assert.deepEqual(page2.events.map((e) => e.seq), [3, 4]);

  const page3 = log.getMissedEvents({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", sinceSeq: 4, limit: 2 });
  assert.equal(page3.hasMore, false);
  assert.deepEqual(page3.events.map((e) => e.seq), [5]);
});

test("signals needsFullResync when a tablet falls behind the ring buffer", () => {
  const { log } = createLog(undefined, 3);
  for (let i = 1; i <= 5; i += 1) {
    log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: "curry", type: "TASK_CREATED", entityId: `t${i}`, payload: {} });
  }

  const stale = log.getMissedEvents({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", sinceSeq: 1 });
  assert.equal(stale.oldestAvailableSeq, 3);
  assert.equal(stale.latestSeq, 5);
  assert.equal(stale.needsFullResync, true);

  const ok = log.getMissedEvents({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", sinceSeq: 2 });
  assert.equal(ok.needsFullResync, false);
  assert.deepEqual(ok.events.map((e) => e.seq), [3, 4, 5]);
});

test("tracks tablet connection states (ONLINE -> STALE -> DISCONNECTED) and lag", () => {
  const { log, advanceMs } = createLog();
  log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: "curry", type: "TASK_CREATED", entityId: "t1", payload: {} });
  const ack = log.recordClientAck({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    clientId: "tab-hsr-curry-1",
    stationId: "curry",
    lastSeenSeq: 1,
  });
  assert.equal(ack.state, "ONLINE");
  assert.equal(ack.pendingMissedCount, 0);

  log.publish({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", stationId: "curry", type: "TASK_CREATED", entityId: "t2", payload: {} });
  advanceMs(15_000);
  assert.equal(log.listConnections(DEFAULT_TENANT_ID, "outlet-hsr")[0].state, "STALE");
  assert.equal(log.listConnections(DEFAULT_TENANT_ID, "outlet-hsr")[0].pendingMissedCount, 1);

  advanceMs(20_000);
  assert.equal(log.listConnections(DEFAULT_TENANT_ID, "outlet-hsr")[0].state, "DISCONNECTED");

  // Reconnect ack clears lag and returns ONLINE.
  const back = log.recordClientAck({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    clientId: "tab-hsr-curry-1",
    stationId: "curry",
    lastSeenSeq: 2,
  });
  assert.equal(back.state, "ONLINE");
  assert.equal(back.pendingMissedCount, 0);
});

test("returns 404 for cross-tenant event reads and acks", () => {
  const { log } = createLog();
  assert.throws(
    () => log.getMissedEvents({ tenantId: "other-company", outletId: "outlet-hsr", sinceSeq: 0 }),
    (err: unknown) => err instanceof AppError && err.statusCode === 404
  );
  assert.throws(
    () => log.recordClientAck({ tenantId: "other-company", outletId: "outlet-hsr", clientId: "x", lastSeenSeq: 0 }),
    (err: unknown) => err instanceof AppError && err.statusCode === 404
  );
});

test("integrates with OrderService to emit recoverable events on order create, cancel, and sold-out", () => {
  const { log } = createLog();
  const seen: string[] = [];
  const unsubscribe = log.subscribe((ev) => seen.push(`${ev.seq}:${ev.type}`));

  const orderService = new OrderService({ eventLog: log });
  const order = orderService.createOrder({
    tenantId: DEFAULT_TENANT_ID,
    outletId: "outlet-hsr",
    brandId: "brand-bowlful",
    channel: "COUNTER",
    items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }],
  });
  orderService.cancelOrder(DEFAULT_TENANT_ID, order.id, "GUEST");
  orderService.setBaseSoldOut(DEFAULT_TENANT_ID, "outlet-hsr", "base-chicken-biryani", true);
  unsubscribe();

  assert.deepEqual(seen, ["1:TASK_CREATED", "2:ORDER_CANCELLED", "3:BASE_SOLD_OUT"]);

  // Simulate tablet reconnecting from seq 1.
  const missed = log.getMissedEvents({ tenantId: DEFAULT_TENANT_ID, outletId: "outlet-hsr", sinceSeq: 1 });
  assert.deepEqual(missed.events.map((e) => e.type), ["ORDER_CANCELLED", "BASE_SOLD_OUT"]);
});
