import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import express from "express";
import { DEFAULT_TENANT_ID, SEED_OUTLETS } from "../src/data/seedCatalog.js";
import { createKitchenEventsRouter } from "../src/routes/kitchenEvents.js";
import { createOrdersRouter } from "../src/routes/orders.js";
import { KitchenEventLog } from "../src/services/kitchenEventLog.js";
import { OrderService } from "../src/services/orderService.js";
import {
  getReconnectDelayMs,
  recoverMissedKitchenUpdates,
} from "../../frontend/src/utils/kitchenReconnect.js";

async function startTestServer() {
  const eventLog = new KitchenEventLog({
    validOutlets: SEED_OUTLETS.map((o) => ({ id: o.id, tenantId: o.tenantId })),
  });
  const orderService = new OrderService({ eventLog });
  const app = express();
  app.use(express.json());
  app.use("/api/v1/orders", createOrdersRouter(orderService));
  app.use("/api/v1/kitchen", createKitchenEventsRouter(eventLog));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to resolve ephemeral test port");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { server, baseUrl, eventLog, orderService };
}

test("exponential backoff caps cleanly for dropped tablet retries", () => {
  assert.equal(getReconnectDelayMs(0), 500);
  assert.equal(getReconnectDelayMs(1), 1000);
  assert.equal(getReconnectDelayMs(2), 2000);
  assert.equal(getReconnectDelayMs(10), 15_000);
});

test("end-to-end screen disconnect recovers every missed ticket with zero duplicates", async () => {
  const { server, baseUrl, eventLog, orderService } = await startTestServer();
  try {
    // 1. Tablet receives ticket seq 1 while online, then drops Wi-Fi.
    orderService.createOrder({
      tenantId: DEFAULT_TENANT_ID,
      outletId: "outlet-hsr",
      brandId: "brand-bowlful",
      channel: "COUNTER",
      items: [{ menuItemId: "item-bf-butter-chicken", qty: 1 }],
    });
    const lastSeenBeforeDrop = eventLog.getLatestSeq(DEFAULT_TENANT_ID, "outlet-hsr");
    assert.equal(lastSeenBeforeDrop, 1);

    // 2. While screen is disconnected, 3 more kitchen events happen (pageLimit=2 forces pagination).
    orderService.createOrder({
      tenantId: DEFAULT_TENANT_ID,
      outletId: "outlet-hsr",
      brandId: "brand-bowlful",
      channel: "TABLE_QR",
      tableCode: "T-05",
      items: [{ menuItemId: "item-bf-paneer-makhani", qty: 1 }],
    });
    orderService.setBaseSoldOut(DEFAULT_TENANT_ID, "outlet-hsr", "base-chicken-biryani", true);
    eventLog.publish({
      tenantId: DEFAULT_TENANT_ID,
      outletId: "outlet-hsr",
      stationId: "curry",
      type: "TASK_READY",
      entityId: "task-99",
      payload: { station: "curry" },
    });

    // 3. Screen reconnects and pulls all missed deltas across multiple pages.
    const recovery = await recoverMissedKitchenUpdates({
      apiBaseUrl: baseUrl,
      tenantId: DEFAULT_TENANT_ID,
      outletId: "outlet-hsr",
      stationId: "curry",
      clientId: "tablet-hsr-curry-1",
      lastSeenSeq: lastSeenBeforeDrop,
      pageLimit: 2,
    });

    assert.equal(recovery.needsFullResync, false);
    assert.equal(recovery.lastSeenSeq, 4);
    assert.deepEqual(
      recovery.recoveredEvents.map((e) => [e.seq, e.type]),
      [
        [2, "TASK_CREATED"],
        [3, "BASE_SOLD_OUT"],
        [4, "TASK_READY"],
      ]
    );

    // 4. Replaying the same recovery from cursor 4 yields 0 duplicates.
    const replay = await recoverMissedKitchenUpdates({
      apiBaseUrl: baseUrl,
      tenantId: DEFAULT_TENANT_ID,
      outletId: "outlet-hsr",
      stationId: "curry",
      clientId: "tablet-hsr-curry-1",
      lastSeenSeq: recovery.lastSeenSeq,
      pageLimit: 2,
    });
    assert.equal(replay.recoveredEvents.length, 0);

    // 5. Shift Lead connections view confirms tablet is ONLINE with 0 lag.
    const res = await fetch(`${baseUrl}/api/v1/kitchen/connections?outletId=outlet-hsr`, {
      headers: { "X-Tenant-Id": DEFAULT_TENANT_ID },
    });
    const body = (await res.json()) as {
      connections: Array<{ clientId: string; state: string; pendingMissedCount: number; lastSeenSeq: number }>;
    };
    assert.equal(res.status, 200);
    assert.equal(body.connections[0].clientId, "tablet-hsr-curry-1");
    assert.equal(body.connections[0].state, "ONLINE");
    assert.equal(body.connections[0].pendingMissedCount, 0);
    assert.equal(body.connections[0].lastSeenSeq, 4);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});
