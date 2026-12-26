export type KitchenEventType =
  | "TASK_CREATED"
  | "TASK_UPDATED"
  | "TASK_READY"
  | "ORDER_READY_TO_PACK"
  | "ORDER_CANCELLED"
  | "BASE_SOLD_OUT"
  | "PROMISED_TIME_CHANGED";

export interface KitchenEvent {
  seq: number; // Strictly increasing per (tenantId, outletId) cursor
  eventId: string;
  tenantId: string;
  outletId: string;
  stationId: string | null; // null = broadcast to every station in the outlet
  type: KitchenEventType;
  entityId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface PublishKitchenEventInput {
  tenantId: string;
  outletId: string;
  stationId?: string | null;
  type: KitchenEventType;
  entityId: string;
  payload: Record<string, unknown>;
}

export interface EventCatchUpResponse {
  tenantId: string;
  outletId: string;
  stationId: string | null;
  sinceSeq: number;
  oldestAvailableSeq: number;
  latestSeq: number;
  missedCount: number;
  hasMore: boolean;
  needsFullResync: boolean;
  events: KitchenEvent[];
}

export type TabletConnectionState = "ONLINE" | "STALE" | "DISCONNECTED";

export interface ClientConnectionRecord {
  clientId: string;
  tenantId: string;
  outletId: string;
  stationId: string | null;
  lastSeenSeq: number;
  lastSeenAt: string;
  latestSeq: number;
  pendingMissedCount: number;
  state: TabletConnectionState;
}
