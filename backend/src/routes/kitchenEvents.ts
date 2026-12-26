import { Router } from "express";
import { DEFAULT_TENANT_ID } from "../data/seedCatalog.js";
import { KitchenEventLog } from "../services/kitchenEventLog.js";
import { AppError } from "../types/order.js";
import { KitchenEventType } from "../types/kitchenEvents.js";

const VALID_EVENT_TYPES: ReadonlySet<string> = new Set([
  "TASK_CREATED",
  "TASK_UPDATED",
  "TASK_READY",
  "ORDER_READY_TO_PACK",
  "ORDER_CANCELLED",
  "BASE_SOLD_OUT",
  "PROMISED_TIME_CHANGED",
]);

function resolveTenantId(headerVal: string | string[] | undefined): string {
  if (typeof headerVal === "string" && headerVal.trim()) return headerVal.trim();
  return process.env.DEFAULT_TENANT_ID || DEFAULT_TENANT_ID;
}

function parseNonNegInt(raw: unknown, field: string): number {
  const num = typeof raw === "string" ? Number(raw) : raw;
  if (typeof num !== "number" || !Number.isInteger(num) || num < 0) {
    throw new AppError(400, "VALIDATION_ERROR", `${field} must be a non-negative integer.`);
  }
  return num;
}

export function createKitchenEventsRouter(eventLog: KitchenEventLog): Router {
  const router = Router();

  // Catch-up endpoint for reconnecting kitchen tablets (BRD R16).
  router.get("/events", (req, res, next) => {
    try {
      const outletId = typeof req.query.outletId === "string" ? req.query.outletId.trim() : "";
      if (!outletId) {
        throw new AppError(400, "VALIDATION_ERROR", "outletId query parameter is required.");
      }

      const sinceSeq =
        req.query.sinceSeq !== undefined ? parseNonNegInt(req.query.sinceSeq, "sinceSeq") : 0;
      const limit =
        req.query.limit !== undefined ? parseNonNegInt(req.query.limit, "limit") : undefined;
      const stationId =
        typeof req.query.stationId === "string" && req.query.stationId.trim()
          ? req.query.stationId.trim()
          : null;

      const catchUp = eventLog.getMissedEvents({
        tenantId: resolveTenantId(req.headers["x-tenant-id"]),
        outletId,
        stationId,
        sinceSeq,
        limit,
      });
      res.json(catchUp);
    } catch (err) {
      next(err);
    }
  });

  // Publish an event (used by station actions / integration tests / Socket.IO bridge).
  router.post("/events", (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const outletId = typeof body.outletId === "string" ? body.outletId.trim() : "";
      const type = typeof body.type === "string" ? body.type.trim() : "";
      const entityId = typeof body.entityId === "string" ? body.entityId.trim() : "";

      if (!outletId || !entityId || !VALID_EVENT_TYPES.has(type)) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "outletId, entityId, and a valid KitchenEventType are required."
        );
      }

      const payload =
        body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {};

      const stationId =
        typeof body.stationId === "string" && body.stationId.trim()
          ? body.stationId.trim()
          : null;

      const event = eventLog.publish({
        tenantId: resolveTenantId(req.headers["x-tenant-id"]),
        outletId,
        stationId,
        type: type as KitchenEventType,
        entityId,
        payload,
      });
      res.status(201).json(event);
    } catch (err) {
      next(err);
    }
  });

  // Tablet heartbeat + acknowledged cursor after catching up.
  router.post("/events/ack", (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const outletId = typeof body.outletId === "string" ? body.outletId.trim() : "";
      const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";

      if (!outletId || !clientId) {
        throw new AppError(400, "VALIDATION_ERROR", "outletId and clientId are required.");
      }

      const lastSeenSeq = parseNonNegInt(body.lastSeenSeq, "lastSeenSeq");
      const stationId =
        typeof body.stationId === "string" && body.stationId.trim()
          ? body.stationId.trim()
          : null;

      const status = eventLog.recordClientAck({
        tenantId: resolveTenantId(req.headers["x-tenant-id"]),
        outletId,
        clientId,
        stationId,
        lastSeenSeq,
      });
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  // Shift Lead / diagnostics view of tablet connectivity and lag.
  router.get("/connections", (req, res, next) => {
    try {
      const outletId = typeof req.query.outletId === "string" ? req.query.outletId.trim() : "";
      if (!outletId) {
        throw new AppError(400, "VALIDATION_ERROR", "outletId query parameter is required.");
      }

      const connections = eventLog.listConnections(
        resolveTenantId(req.headers["x-tenant-id"]),
        outletId
      );
      res.json({ outletId, count: connections.length, connections });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
