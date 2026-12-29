import { useEffect, useMemo, useState } from "react";
import "./App.css";
import {
  type KitchenEventDelta,
  recoverMissedKitchenUpdates,
} from "./utils/kitchenReconnect";

type OrderChannel = "COUNTER" | "CAPTAIN" | "TABLE_QR" | "ORDER_DESK" | "APP_1" | "APP_2";

interface Outlet {
  id: string;
  name: string;
}

interface Brand {
  id: string;
  name: string;
  colorHex: string;
}

interface MenuItem {
  id: string;
  brandId: string;
  sku: string;
  name: string;
  vegStatus: string;
  ownPricePaise: number;
  appPricePaise: number | null;
  prepTimeMin: number;
  packagingCode: string | null;
  outletOwnPrices?: Record<string, number>;
}

interface CreatedOrder {
  orderNumber: string;
  channel: string;
  pricingTier: string;
  maskedHandoverCode: string;
  totalPaise: number;
  gstIncludedPaise: number;
  promisedReadyAt: string;
  items: Array<{ itemName: string; qty: number; lineTotalPaise: number }>;
}

const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:5000";
const CHANNELS: Array<{ id: OrderChannel; label: string }> = [
  { id: "COUNTER", label: "Counter" },
  { id: "CAPTAIN", label: "Captain" },
  { id: "TABLE_QR", label: "Table QR" },
  { id: "ORDER_DESK", label: "Order Desk" },
  { id: "APP_1", label: "App 1" },
  { id: "APP_2", label: "App 2" },
];

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

export function App() {
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [outletId, setOutletId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [channel, setChannel] = useState<OrderChannel>("COUNTER");
  const [tableCode, setTableCode] = useState("");
  const [captainName, setCaptainName] = useState("");
  const [appOrderNumber, setAppOrderNumber] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createdOrder, setCreatedOrder] = useState<CreatedOrder | null>(null);

  // Reconnect recovery panel state (Week 3 deliverable)
  const [isOnline, setIsOnline] = useState(true);
  const [lastSeenSeq, setLastSeenSeq] = useState(0);
  const [recoveredEvents, setRecoveredEvents] = useState<KitchenEventDelta[]>([]);
  const [syncMessage, setSyncMessage] = useState("");

  useEffect(() => {
    fetch(`${API_BASE}/api/v1/orders/catalog/sample`)
      .then((res) => res.json())
      .then((data) => {
        setOutlets(data.outlets || []);
        setBrands(data.brands || []);
        setItems(data.items || []);
        if (data.outlets?.[0]) setOutletId(data.outlets[0].id);
        if (data.brands?.[0]) setBrandId(data.brands[0].id);
      })
      .catch(() =>
        setError(`Could not reach backend API at ${API_BASE}. Start backend on port 5000.`)
      );
  }, []);

  const activeBrand = brands.find((b) => b.id === brandId);
  const brandItems = useMemo(() => items.filter((i) => i.brandId === brandId), [items, brandId]);

  const changeQty = (id: string, delta: number) => {
    setQuantities((prev) => ({
      ...prev,
      [id]: Math.max(0, (prev[id] || 0) + delta),
    }));
  };

  const selectedLines = brandItems
    .filter((i) => (quantities[i.id] || 0) > 0)
    .map((i) => ({ menuItemId: i.id, qty: quantities[i.id] }));

  const handleCreateOrder = async () => {
    setError("");
    setCreatedOrder(null);
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/v1/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outletId,
          brandId,
          channel,
          items: selectedLines,
          tableCode: channel === "TABLE_QR" ? tableCode : undefined,
          captainName: channel === "CAPTAIN" ? captainName : undefined,
          appOrderNumber: channel === "APP_1" || channel === "APP_2" ? appOrderNumber : undefined,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setError(payload?.error?.message || "Failed to place order.");
        return;
      }
      setCreatedOrder(payload);
      setQuantities({});
      if (isOnline) {
        await handleCatchUp(outletId, lastSeenSeq);
      } else {
        setSyncMessage("Tablet is offline — order saved on server; click Reconnect & Catch Up.");
      }
    } catch {
      setError("Network error while creating order.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCatchUp = async (targetOutlet = outletId, cursor = lastSeenSeq) => {
    if (!targetOutlet) return;
    setSyncMessage("");
    try {
      const result = await recoverMissedKitchenUpdates({
        apiBaseUrl: API_BASE,
        outletId: targetOutlet,
        clientId: `web-desk-${targetOutlet}`,
        lastSeenSeq: cursor,
      });
      setIsOnline(true);
      setLastSeenSeq(result.lastSeenSeq);
      if (result.needsFullResync) {
        setSyncMessage("Buffer rolled over — full snapshot refresh requested.");
        return;
      }
      if (result.recoveredEvents.length > 0) {
        setRecoveredEvents((prev) => {
          const existing = new Set(prev.map((e) => e.seq));
          const merged = [
            ...prev,
            ...result.recoveredEvents.filter((e) => !existing.has(e.seq)),
          ];
          return merged.sort((a, b) => b.seq - a.seq);
        });
        setSyncMessage(
          `Recovered ${result.recoveredEvents.length} missed event(s); cursor now at seq ${result.lastSeenSeq}.`
        );
      } else {
        setSyncMessage(`Up to date (cursor seq ${result.lastSeenSeq}).`);
      }
    } catch {
      setSyncMessage("Catch-up failed — backend unreachable.");
    }
  };

  return (
    <div className="tt-shell">
      <div className="tt-header">
        <div>
          <h1>TableTurn — Order &amp; Kitchen Recovery Desk</h1>
          <p>
            Counter, Captain, Table QR, Order Desk &amp; Delivery Apps • Server-calculated totals •
            Cursor-based reconnect recovery
          </p>
        </div>
        {activeBrand && (
          <span className="tt-brand-pill" style={{ background: activeBrand.colorHex }}>
            {activeBrand.name}
          </span>
        )}
      </div>

      <div className="tt-grid">
        <div className="tt-card">
          <h2>1. Place Order (Server Calculates Total)</h2>
          <div className="tt-row">
            <label className="tt-label">
              Kitchen / Outlet
              <select
                value={outletId}
                onChange={(e) => {
                  setOutletId(e.target.value);
                  setLastSeenSeq(0);
                  setRecoveredEvents([]);
                }}
              >
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="tt-label">
              Brand (Plain Header — C-10)
              <select
                value={brandId}
                onChange={(e) => {
                  setBrandId(e.target.value);
                  setQuantities({});
                }}
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="tt-channels">
            {CHANNELS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`tt-pill ${channel === c.id ? "active" : ""}`}
                onClick={() => setChannel(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>

          {channel === "TABLE_QR" && (
            <div className="tt-row">
              <label className="tt-label">
                Table Code (required)
                <input
                  value={tableCode}
                  onChange={(e) => setTableCode(e.target.value)}
                  placeholder="e.g. T-07"
                />
              </label>
            </div>
          )}

          {channel === "CAPTAIN" && (
            <div className="tt-row">
              <label className="tt-label">
                Captain Name
                <input
                  value={captainName}
                  onChange={(e) => setCaptainName(e.target.value)}
                  placeholder="e.g. Ramesh"
                />
              </label>
            </div>
          )}

          {(channel === "APP_1" || channel === "APP_2") && (
            <div className="tt-row">
              <label className="tt-label">
                App Order Number (deduplicated)
                <input
                  value={appOrderNumber}
                  onChange={(e) => setAppOrderNumber(e.target.value)}
                  placeholder="e.g. SW-88213"
                />
              </label>
            </div>
          )}

          {brandItems.map((item) => {
            const isApp = channel === "APP_1" || channel === "APP_2";
            const price = isApp
              ? item.appPricePaise ?? 0
              : item.outletOwnPrices?.[outletId] ?? item.ownPricePaise;
            return (
              <div className="tt-item" key={item.id}>
                <div>
                  <strong>{item.name}</strong>
                  <div className="tt-meta">
                    {item.sku} • {item.vegStatus} • {item.prepTimeMin}m • Pkg:{" "}
                    {item.packagingCode || "MISSING"} • {formatInr(price)}
                  </div>
                </div>
                <div className="tt-qty">
                  <button type="button" onClick={() => changeQty(item.id, -1)}>
                    −
                  </button>
                  <span>{quantities[item.id] || 0}</span>
                  <button type="button" onClick={() => changeQty(item.id, 1)}>
                    +
                  </button>
                </div>
              </div>
            );
          })}

          <button
            type="button"
            className="tt-primary"
            disabled={submitting || selectedLines.length === 0}
            onClick={handleCreateOrder}
          >
            {submitting ? "Creating order..." : "Create Order (Server Totals)"}
          </button>

          {error && <div className="tt-error">{error}</div>}
        </div>

        <div className="tt-stack">
          <div className="tt-card">
            <h2>2. Server-Confirmed Order</h2>
            {!createdOrder ? (
              <p className="tt-meta">
                Place an order to see the authoritative server total, GST-inclusive note, promised
                ready time, and masked bag-label code (<code>**XX</code>).
              </p>
            ) : (
              <div className="tt-result">
                <div>
                  <strong>Order:</strong> {createdOrder.orderNumber} ({createdOrder.channel})
                </div>
                <div>
                  <strong>Pricing tier:</strong> {createdOrder.pricingTier}
                </div>
                <div>
                  <strong>Bag label code:</strong> {createdOrder.maskedHandoverCode}
                </div>
                <div>
                  <strong>Promised ready:</strong>{" "}
                  {new Date(createdOrder.promisedReadyAt).toLocaleTimeString()}
                </div>
                <hr />
                {createdOrder.items.map((line, idx) => (
                  <div key={idx} className="tt-total-row" style={{ fontWeight: 400 }}>
                    <span>
                      {line.qty}× {line.itemName}
                    </span>
                    <span>{formatInr(line.lineTotalPaise)}</span>
                  </div>
                ))}
                <div className="tt-total-row">
                  <span>Server Total</span>
                  <span>{formatInr(createdOrder.totalPaise)}</span>
                </div>
                {createdOrder.gstIncludedPaise > 0 && (
                  <div className="tt-meta">
                    Includes 5% GST: {formatInr(createdOrder.gstIncludedPaise)}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="tt-card">
            <h2>
              3. Tablet Reconnect Recovery{" "}
              <span
                className={`tt-status-badge ${isOnline ? "tt-status-online" : "tt-status-offline"}`}
              >
                {isOnline ? "ONLINE" : "OFFLINE"}
              </span>
            </h2>
            <p className="tt-meta">
              Cursor <code>lastSeenSeq = {lastSeenSeq}</code>. Toggle offline, place orders, then
              click Reconnect to recover missed kitchen events with zero duplicates.
            </p>
            <div className="tt-row" style={{ marginTop: 8, marginBottom: 4 }}>
              <button
                type="button"
                className="tt-secondary"
                onClick={() => setIsOnline((prev) => !prev)}
              >
                {isOnline ? "Simulate Drop" : "Stay Offline"}
              </button>
              <button
                type="button"
                className="tt-secondary"
                onClick={() => handleCatchUp(outletId, lastSeenSeq)}
              >
                Reconnect &amp; Catch Up
              </button>
            </div>
            {syncMessage && <div className="tt-meta">{syncMessage}</div>}
            <ul className="tt-event-list">
              {recoveredEvents.length === 0 ? (
                <li className="tt-meta">No recovered events yet.</li>
              ) : (
                recoveredEvents.map((ev) => (
                  <li key={ev.eventId}>
                    <span>
                      <strong>#{ev.seq}</strong> {ev.type}
                    </span>
                    <span className="tt-meta">{new Date(ev.createdAt).toLocaleTimeString()}</span>
                  </li>
                ))
              )}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
