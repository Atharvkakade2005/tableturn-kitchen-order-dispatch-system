export interface KitchenEventDelta {
  seq: number;
  eventId: string;
  tenantId: string;
  outletId: string;
  stationId: string | null;
  type: string;
  entityId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CatchUpPayload {
  sinceSeq: number;
  latestSeq: number;
  hasMore: boolean;
  needsFullResync: boolean;
  events: KitchenEventDelta[];
}

export interface ReconnectRecoveryResult {
  recoveredEvents: KitchenEventDelta[];
  lastSeenSeq: number;
  needsFullResync: boolean;
}

/**
 * Exponential backoff delay helper (caps at 15 seconds) for dropped tablet Wi-Fi connections.
 */
export function getReconnectDelayMs(attempt: number, baseMs = 500, maxMs = 15_000): number {
  const safeAttempt = Math.max(0, attempt);
  return Math.min(maxMs, baseMs * 2 ** safeAttempt);
}

/**
 * Cursor-based catch-up client used by Ashwini's Socket.IO station screens on reconnect.
 * - Pulls paginated deltas from GET /api/v1/kitchen/events?sinceSeq=...
 * - Deduplicates strictly by `event.seq` so replayed events are never applied twice.
 * - Sends POST /api/v1/kitchen/events/ack so Shift Leads see the tablet back ONLINE.
 */
export async function recoverMissedKitchenUpdates(options: {
  apiBaseUrl: string;
  tenantId?: string;
  outletId: string;
  stationId?: string;
  clientId: string;
  lastSeenSeq: number;
  pageLimit?: number;
  fetchImpl?: typeof fetch;
}): Promise<ReconnectRecoveryResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const seenSeqs = new Set<number>();
  const recoveredEvents: KitchenEventDelta[] = [];

  let cursor = options.lastSeenSeq;
  let hasMore = true;
  let needsFullResync = false;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options.tenantId) {
    headers["X-Tenant-Id"] = options.tenantId;
  }

  while (hasMore) {
    const query = new URLSearchParams({
      outletId: options.outletId,
      sinceSeq: String(cursor),
      limit: String(options.pageLimit ?? 100),
    });
    if (options.stationId) {
      query.set("stationId", options.stationId);
    }

    const res = await fetchFn(`${options.apiBaseUrl}/api/v1/kitchen/events?${query.toString()}`, {
      method: "GET",
      headers,
    });
    if (!res.ok) {
      throw new Error(`Catch-up failed with HTTP ${res.status}`);
    }

    const data = (await res.json()) as CatchUpPayload;
    if (data.needsFullResync) {
      needsFullResync = true;
      break;
    }

    for (const ev of data.events) {
      if (ev.seq > options.lastSeenSeq && !seenSeqs.has(ev.seq)) {
        seenSeqs.add(ev.seq);
        recoveredEvents.push(ev);
      }
      if (ev.seq > cursor) {
        cursor = ev.seq;
      }
    }

    hasMore = data.hasMore && data.events.length > 0;
  }

  recoveredEvents.sort((a, b) => a.seq - b.seq);

  if (!needsFullResync) {
    await fetchFn(`${options.apiBaseUrl}/api/v1/kitchen/events/ack`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        outletId: options.outletId,
        stationId: options.stationId,
        clientId: options.clientId,
        lastSeenSeq: cursor,
      }),
    });
  }

  return {
    recoveredEvents,
    lastSeenSeq: cursor,
    needsFullResync,
  };
}
