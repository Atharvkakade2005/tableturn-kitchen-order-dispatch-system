# TableTurn Phase 1 — REST API Documentation

Base URL (local): `http://localhost:5000`  
Default Tenant Header: `X-Tenant-Id: bowlful-kitchens` *(optional locally; defaults to `DEFAULT_TENANT_ID`)*  
Design Reference: **TableTurn System Design Document v1.4 (`LV/DEL/SDD/2026-144`)**

## Security & Design Rules
- **Multi-tenant isolation:** Accessing an outlet, brand, menu item, order, or event stream belonging to another tenant returns **`404 Not Found`** (never `403`, avoiding resource existence leaks).
- **Authoritative server-side pricing:** Client-sent `unitPricePaise`, `subtotalPaise`, `gstIncludedPaise`, and `totalPaise` are ignored. All currency values use **integer paise** (`INR × 100`).
- **Brand recording (`C-02`):** `brandId` is stored on both `Order` and every `OrderItem`.
- **Per-kitchen sold-out (`C-07`):** Sold-out state is keyed by `(outletId, baseId)`.
- **Masked bag-label code (`A-07`):** `maskedHandoverCode` exposes only the final two digits (`**XX`).

---

## 1. Health Check

### `GET /health`
Used by Render and Docker health checks.

**Response `200 OK`:**
```json
{
  "status": "ok",
  "service": "tableturn-backend"
}
```

---

## 2. Orders API (`/api/v1/orders`)

### `GET /api/v1/orders/catalog/sample`
Returns seeded outlets, brands, and live menu items (integer-paise pricing) for the tenant.

### `POST /api/v1/orders`
Creates an order across **`COUNTER`**, **`CAPTAIN`**, **`TABLE_QR`**, **`ORDER_DESK`**, **`WEBSITE`**, **`PHONE`**, **`APP_1`**, or **`APP_2`**.

**Request body:**
```json
{
  "outletId": "outlet-wf",
  "brandId": "brand-bowlful",
  "channel": "TABLE_QR",
  "tableCode": "T-04",
  "items": [
    {
      "menuItemId": "item-bf-butter-chicken",
      "qty": 2,
      "portionCode": "LRG",
      "choiceIds": ["ch-extra-roti"]
    }
  ]
}
```

**Channel rules:**
- `TABLE_QR`: requires `tableCode` (`400 TABLE_CODE_REQUIRED` if missing).
- `APP_1` / `APP_2`: requires `appOrderNumber` (`400`) and deduplicates `(tenantId, appSource, appOrderNumber)` (`409 DUPLICATE_APP_ORDER`).
- `idempotencyKey`: optional; replaying the same key returns the existing order.

**Response `201 Created`:**
```json
{
  "id": "uuid",
  "orderNumber": "BO-1001",
  "tenantId": "bowlful-kitchens",
  "outletId": "outlet-wf",
  "brandId": "brand-bowlful",
  "channel": "TABLE_QR",
  "pricingTier": "OWN_SITE",
  "status": "PLACED",
  "tableCode": "T-04",
  "maskedHandoverCode": "**42",
  "subtotalPaise": 68800,
  "gstIncludedPaise": 3276,
  "totalPaise": 68800,
  "promisedReadyAt": "2026-12-29T05:00:00.000Z",
  "items": [ ... ]
}
```
*Side effect:* Auto-publishes a monotonic `TASK_CREATED` event to the outlet's kitchen event log.

### `GET /api/v1/orders`
Lists tenant orders. Optional query params: `outletId`, `brandId`, `channel`, `status`.

### `GET /api/v1/orders/:id`
Returns one order belonging to the tenant. Returns **`404 ORDER_NOT_FOUND`** for missing or cross-tenant orders.

### `POST /api/v1/orders/:id/cancel`
Cancels an order in `PLACED`, `IN_PREP`, `READY_TO_PACK`, or `PACKED`.

**Request body:**
```json
{
  "reason": "GUEST",
  "note": "Optional unless reason is OTHER"
}
```
Allowed `reason` enum: `GUEST`, `APP`, `ITEM_SOLD_OUT`, `KITCHEN_DELAY`, `OTHER` (`note` required for `OTHER`).  
*Side effect:* Auto-publishes `ORDER_CANCELLED` to the outlet's kitchen event log.

### `GET /api/v1/orders/delayed?outletId=...`
Evaluates active orders against **C-06** rider-delay thresholds (`>15 min` = `REHEAT_DUE`, hot items only; `>30 min` = `SHIFT_LEAD_ESCALATED`, interim `P-04` Option A `promisedReadyAt`) and returns all delayed orders.

### `POST /api/v1/orders/:id/evaluate-delay`
Evaluates one order for rider delay (accepts optional `{ "asOf": "ISO-8601" }` for testing/demos). Returns `{ evaluation, order }`; emits `PROMISED_TIME_CHANGED` to `KitchenEventLog` whenever status or `reheatFlag` changes.

---

## 3. Kitchen Events & Reconnect Catch-Up API (`/api/v1/kitchen`)

Implements **BRD R16 / SDD v1.4 §6.3** dropped-connection recovery using strictly increasing integer `seq` cursors per `(tenantId, outletId)`.

### `GET /api/v1/kitchen/events`
Fetches missed deltas for a reconnecting station tablet.

**Query parameters:**
- `outletId` *(required)*
- `sinceSeq` *(default `0`, non-negative integer)*
- `stationId` *(optional; when set, returns matching station events **plus** kitchen-wide broadcasts where `stationId === null`)*
- `limit` *(default `100`, range `1–500`)*

**Response `200 OK`:**
```json
{
  "tenantId": "bowlful-kitchens",
  "outletId": "outlet-hsr",
  "stationId": "curry",
  "sinceSeq": 1,
  "oldestAvailableSeq": 1,
  "latestSeq": 4,
  "missedCount": 2,
  "hasMore": false,
  "needsFullResync": false,
  "events": [ ... ]
}
```
If a tablet stayed offline long enough that earlier events were evicted from the bounded ring buffer, **`needsFullResync: true`** instructs it to load a full snapshot.

### `POST /api/v1/kitchen/events`
Publishes a kitchen event (used by station actions, Socket.IO bridge, or testing).  
Allowed `type`: `TASK_CREATED`, `TASK_UPDATED`, `TASK_READY`, `ORDER_READY_TO_PACK`, `ORDER_CANCELLED`, `BASE_SOLD_OUT`, `PROMISED_TIME_CHANGED`.

### `POST /api/v1/kitchen/events/ack`
Records a tablet heartbeat and last processed `seq` cursor after catching up.

**Request body:**
```json
{
  "outletId": "outlet-hsr",
  "clientId": "tablet-hsr-curry-1",
  "stationId": "curry",
  "lastSeenSeq": 4
}
```

### `GET /api/v1/kitchen/connections?outletId=...`
Lists registered station tablets with `state` (`ONLINE`, `STALE`, `DISCONNECTED`), `lastSeenSeq`, `latestSeq`, and `pendingMissedCount`.

---

## 4. Daily Summary Reports API (`/api/v1/reports`)

### `GET /api/v1/reports/day?outletId=...&date=YYYY-MM-DD`
Implements **BRD R23 / SDD v1.4 §6.5 & §10**. Returns per-kitchen totals, `isClosed` flag, and per-brand breakdowns (`orderCount`, `cancelledCount`, `lateOrdersCount`, `totalSalesPaise`, `salesByChannelPaise`, and `avgPromisedPrepMinutes`). Cross-tenant `outletId` returns `404`.

### `GET /api/v1/reports/group/day?date=YYYY-MM-DD`
Returns a group-level daily rollup combining **every kitchen/outlet** of the tenant with `allOutletsClosed` and aggregated channel/order/sales totals.

### `POST /api/v1/reports/day/close`
Freezes a kitchen's business day (`{ "outletId": "outlet-hsr", "date": "2027-01-01", "closedBy": "Ananya Rao" }`). Idempotent. Once closed, **new orders and cancellations for that `(tenantId, outletId, date)` return `409 DAY_CLOSED`**, guaranteeing closed-day immutability.

---

## 5. Error Format & Status Codes
```json
{
  "error": {
    "code": "BASE_SOLD_OUT",
    "message": "Chicken Biryani Bowl is sold out at HSR Layout."
  }
}
```

| HTTP | Error Codes |
|---|---|
| `400` | `VALIDATION_ERROR`, `TABLE_CODE_REQUIRED`, `APP_ORDER_NUMBER_REQUIRED`, `INVALID_QTY`, `INVALID_PORTION`, `INVALID_CHOICE`, `CANCEL_NOTE_REQUIRED`, `CROSS_BRAND_ITEM`, `EMPTY_ORDER` |
| `404` | `OUTLET_NOT_FOUND`, `BRAND_NOT_FOUND`, `MENU_ITEM_NOT_FOUND`, `ORDER_NOT_FOUND`, `NOT_FOUND` |
| `409` | `BASE_SOLD_OUT`, `BRAND_PAUSED`, `DUPLICATE_APP_ORDER`, `ITEM_NOT_LIVE`, `ILLEGAL_STATE_TRANSITION` |
| `422` | `APP_PRICE_MISSING` |

---

## 5. Quick Verification (PowerShell)
```powershell
# Health check
Invoke-RestMethod http://localhost:5000/health

# Run all 15 unit + end-to-end disconnect tests
cd backend
npm test
```
