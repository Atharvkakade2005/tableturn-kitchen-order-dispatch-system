import crypto from "node:crypto";
import { AppError } from "../types/order.js";
import {
  ClientConnectionRecord,
  EventCatchUpResponse,
  KitchenEvent,
  PublishKitchenEventInput,
  TabletConnectionState,
} from "../types/kitchenEvents.js";

export type KitchenEventListener = (event: KitchenEvent) => void;

export interface KitchenEventLogOptions {
  validOutlets?: Array<{ id: string; tenantId: string }>;
  maxEventsPerOutlet?: number;
  staleAfterMs?: number;
  disconnectedAfterMs?: number;
  now?: () => Date;
}

interface OutletStream {
  nextSeq: number;
  events: KitchenEvent[];
}

interface StoredClient {
  clientId: string;
  tenantId: string;
  outletId: string;
  stationId: string | null;
  lastSeenSeq: number;
  lastSeenAt: Date;
}

/**
 * Per-outlet monotonic event log and reconnection catch-up store (BRD R16 / SDD v1.4 §6.3).
 *
 * - Every kitchen event receives a strictly increasing integer `seq` per (tenantId, outletId).
 * - When a station tablet drops Wi-Fi and reconnects, it requests all deltas with `seq > lastSeenSeq`.
 * - If the tablet fell behind the bounded ring buffer, `needsFullResync = true` instructs it to
 *   refresh a full kitchen snapshot instead of silently missing older tickets.
 * - Socket.IO layers (Ashwini's station KDS screens) subscribe via `subscribe()` to emit within 2s.
 */
export class KitchenEventLog {
  private readonly outletTenants: Map<string, string>;
  private readonly maxEventsPerOutlet: number;
  private readonly staleAfterMs: number;
  private readonly disconnectedAfterMs: number;
  private readonly now: () => Date;

  private readonly streams: Map<string, OutletStream> = new Map();
  private readonly clients: Map<string, StoredClient> = new Map();
  private readonly listeners: Set<KitchenEventListener> = new Set();

  constructor(options: KitchenEventLogOptions = {}) {
    this.outletTenants = new Map(
      (options.validOutlets ?? []).map((o) => [o.id, o.tenantId])
    );
    this.maxEventsPerOutlet = options.maxEventsPerOutlet ?? 5000;
    this.staleAfterMs = options.staleAfterMs ?? 15_000;
    this.disconnectedAfterMs = options.disconnectedAfterMs ?? 45_000;
    this.now = options.now ?? (() => new Date());
  }

  public registerOutlet(outletId: string, tenantId: string): void {
    this.outletTenants.set(outletId, tenantId);
  }

  public subscribe(listener: KitchenEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public publish(input: PublishKitchenEventInput): KitchenEvent {
    this.assertOutletAccess(input.tenantId, input.outletId);

    const stream = this.getOrCreateStream(input.tenantId, input.outletId);
    const seq = stream.nextSeq;
    stream.nextSeq += 1;

    const event: KitchenEvent = {
      seq,
      eventId: crypto.randomUUID(),
      tenantId: input.tenantId,
      outletId: input.outletId,
      stationId: input.stationId ?? null,
      type: input.type,
      entityId: input.entityId,
      payload: input.payload,
      createdAt: this.now().toISOString(),
    };

    stream.events.push(event);
    if (stream.events.length > this.maxEventsPerOutlet) {
      stream.events.shift();
    }

    for (const listener of this.listeners) {
      listener(event);
    }

    return event;
  }

  public getMissedEvents(params: {
    tenantId: string;
    outletId: string;
    stationId?: string | null;
    sinceSeq: number;
    limit?: number;
  }): EventCatchUpResponse {
    this.assertOutletAccess(params.tenantId, params.outletId);

    if (!Number.isInteger(params.sinceSeq) || params.sinceSeq < 0) {
      throw new AppError(400, "INVALID_SINCE_SEQ", "sinceSeq must be a non-negative integer.");
    }

    const limit = params.limit ?? 100;
    if (!Number.isInteger(limit) || limit <= 0 || limit > 500) {
      throw new AppError(400, "INVALID_LIMIT", "limit must be an integer between 1 and 500.");
    }

    const stream = this.streams.get(this.streamKey(params.tenantId, params.outletId));
    const latestSeq = stream ? stream.nextSeq - 1 : 0;
    const oldestAvailableSeq =
      stream && stream.events.length > 0 ? stream.events[0].seq : latestSeq + 1;

    // Tablet was offline long enough that earlier events were evicted from buffer.
    const needsFullResync =
      stream !== undefined &&
      stream.events.length > 0 &&
      params.sinceSeq < oldestAvailableSeq - 1;

    const stationFilter = params.stationId?.trim() || null;
    const matching = stream
      ? stream.events.filter((ev) => {
          if (ev.seq <= params.sinceSeq) return false;
          if (!stationFilter) return true;
          // Broadcast events (stationId === null) apply to every station in the kitchen.
          return ev.stationId === null || ev.stationId === stationFilter;
        })
      : [];

    const page = matching.slice(0, limit);
    return {
      tenantId: params.tenantId,
      outletId: params.outletId,
      stationId: stationFilter,
      sinceSeq: params.sinceSeq,
      oldestAvailableSeq,
      latestSeq,
      missedCount: matching.length,
      hasMore: matching.length > limit,
      needsFullResync,
      events: page,
    };
  }

  public recordClientAck(params: {
    tenantId: string;
    outletId: string;
    clientId: string;
    stationId?: string | null;
    lastSeenSeq: number;
  }): ClientConnectionRecord {
    this.assertOutletAccess(params.tenantId, params.outletId);

    if (!params.clientId.trim()) {
      throw new AppError(400, "CLIENT_ID_REQUIRED", "clientId is required.");
    }
    if (!Number.isInteger(params.lastSeenSeq) || params.lastSeenSeq < 0) {
      throw new AppError(400, "INVALID_LAST_SEEN_SEQ", "lastSeenSeq must be a non-negative integer.");
    }

    const stream = this.streams.get(this.streamKey(params.tenantId, params.outletId));
    const latestSeq = stream ? stream.nextSeq - 1 : 0;
    const clampedSeq = Math.min(params.lastSeenSeq, latestSeq);

    const key = `${params.tenantId}::${params.outletId}::${params.clientId.trim()}`;
    const stored: StoredClient = {
      clientId: params.clientId.trim(),
      tenantId: params.tenantId,
      outletId: params.outletId,
      stationId: params.stationId?.trim() || null,
      lastSeenSeq: clampedSeq,
      lastSeenAt: this.now(),
    };
    this.clients.set(key, stored);

    return this.toConnectionRecord(stored);
  }

  public listConnections(tenantId: string, outletId: string): ClientConnectionRecord[] {
    this.assertOutletAccess(tenantId, outletId);
    return [...this.clients.values()]
      .filter((c) => c.tenantId === tenantId && c.outletId === outletId)
      .map((c) => this.toConnectionRecord(c))
      .sort((a, b) => a.clientId.localeCompare(b.clientId));
  }

  public getLatestSeq(tenantId: string, outletId: string): number {
    this.assertOutletAccess(tenantId, outletId);
    const stream = this.streams.get(this.streamKey(tenantId, outletId));
    return stream ? stream.nextSeq - 1 : 0;
  }

  private toConnectionRecord(client: StoredClient): ClientConnectionRecord {
    const stream = this.streams.get(this.streamKey(client.tenantId, client.outletId));
    const latestSeq = stream ? stream.nextSeq - 1 : 0;
    const ageMs = Math.max(0, this.now().getTime() - client.lastSeenAt.getTime());

    let state: TabletConnectionState = "ONLINE";
    if (ageMs >= this.disconnectedAfterMs) {
      state = "DISCONNECTED";
    } else if (ageMs >= this.staleAfterMs) {
      state = "STALE";
    }

    const pendingMissedCount = stream
      ? stream.events.filter(
          (ev) =>
            ev.seq > client.lastSeenSeq &&
            (!client.stationId || ev.stationId === null || ev.stationId === client.stationId)
        ).length
      : 0;

    return {
      clientId: client.clientId,
      tenantId: client.tenantId,
      outletId: client.outletId,
      stationId: client.stationId,
      lastSeenSeq: client.lastSeenSeq,
      lastSeenAt: client.lastSeenAt.toISOString(),
      latestSeq,
      pendingMissedCount,
      state,
    };
  }

  private getOrCreateStream(tenantId: string, outletId: string): OutletStream {
    const key = this.streamKey(tenantId, outletId);
    let stream = this.streams.get(key);
    if (!stream) {
      stream = { nextSeq: 1, events: [] };
      this.streams.set(key, stream);
    }
    return stream;
  }

  private streamKey(tenantId: string, outletId: string): string {
    return `${tenantId}::${outletId}`;
  }

  private assertOutletAccess(tenantId: string, outletId: string): void {
    // If outlets are registered, enforce strict cross-tenant 404 isolation.
    if (this.outletTenants.size > 0) {
      const ownerTenant = this.outletTenants.get(outletId);
      if (!ownerTenant || ownerTenant !== tenantId) {
        throw new AppError(404, "OUTLET_NOT_FOUND", "Outlet not found.");
      }
    }
  }
}
