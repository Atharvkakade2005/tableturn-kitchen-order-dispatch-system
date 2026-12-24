import { Router } from "express";
import { DEFAULT_TENANT_ID } from "../data/seedCatalog.js";
import { OrderService } from "../services/orderService.js";
import {
  AppError,
  CancellationReason,
  OrderChannel,
  OrderItemInput,
  OrderStatus,
} from "../types/order.js";

const VALID_CHANNELS: ReadonlySet<string> = new Set([
  "COUNTER",
  "CAPTAIN",
  "TABLE_QR",
  "ORDER_DESK",
  "WEBSITE",
  "PHONE",
  "APP_1",
  "APP_2",
]);

const VALID_CANCEL_REASONS: ReadonlySet<string> = new Set([
  "GUEST",
  "APP",
  "ITEM_SOLD_OUT",
  "KITCHEN_DELAY",
  "OTHER",
]);

function resolveTenantId(headerVal: string | string[] | undefined): string {
  if (typeof headerVal === "string" && headerVal.trim()) return headerVal.trim();
  return process.env.DEFAULT_TENANT_ID || DEFAULT_TENANT_ID;
}

function asNonEmptyString(val: unknown): string | null {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function parseItems(raw: unknown): OrderItemInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AppError(400, "VALIDATION_ERROR", "items must be a non-empty array.");
  }
  return raw.map((entry, idx) => {
    if (!entry || typeof entry !== "object") {
      throw new AppError(400, "VALIDATION_ERROR", `items[${idx}] must be an object.`);
    }
    const obj = entry as Record<string, unknown>;
    const menuItemId = asNonEmptyString(obj.menuItemId);
    const qty = obj.qty;
    if (!menuItemId) {
      throw new AppError(400, "VALIDATION_ERROR", `items[${idx}].menuItemId is required.`);
    }
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty <= 0) {
      throw new AppError(400, "VALIDATION_ERROR", `items[${idx}].qty must be a positive integer.`);
    }
    const choiceIds = Array.isArray(obj.choiceIds)
      ? obj.choiceIds.filter((c): c is string => typeof c === "string")
      : undefined;

    return {
      menuItemId,
      qty,
      portionCode: asOptionalString(obj.portionCode),
      choiceIds,
    };
  });
}

export function createOrdersRouter(orderService: OrderService): Router {
  const router = Router();

  router.get("/catalog/sample", (req, res) => {
    const tenantId = resolveTenantId(req.headers["x-tenant-id"]);
    res.json(orderService.getCatalog(tenantId));
  });

  router.post("/", (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const outletId = asNonEmptyString(body.outletId);
      const brandId = asNonEmptyString(body.brandId);
      const channel = asNonEmptyString(body.channel);

      if (!outletId || !brandId || !channel || !VALID_CHANNELS.has(channel)) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "outletId, brandId, and a valid channel (COUNTER, CAPTAIN, TABLE_QR, ORDER_DESK, WEBSITE, PHONE, APP_1, APP_2) are required."
        );
      }

      const created = orderService.createOrder({
        tenantId: resolveTenantId(req.headers["x-tenant-id"]),
        outletId,
        brandId,
        channel: channel as OrderChannel,
        items: parseItems(body.items),
        tableCode: asOptionalString(body.tableCode),
        captainName: asOptionalString(body.captainName),
        customerName: asOptionalString(body.customerName),
        appOrderNumber: asOptionalString(body.appOrderNumber),
        appPromisedAt: asOptionalString(body.appPromisedAt),
        idempotencyKey: asOptionalString(body.idempotencyKey),
        handoverCode: asOptionalString(body.handoverCode),
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.get("/", (req, res) => {
    const tenantId = resolveTenantId(req.headers["x-tenant-id"]);
    const orders = orderService.listOrders(tenantId, {
      outletId: typeof req.query.outletId === "string" ? req.query.outletId : undefined,
      brandId: typeof req.query.brandId === "string" ? req.query.brandId : undefined,
      channel: typeof req.query.channel === "string" ? (req.query.channel as OrderChannel) : undefined,
      status: typeof req.query.status === "string" ? (req.query.status as OrderStatus) : undefined,
    });
    res.json({ count: orders.length, orders });
  });

  router.get("/:id", (req, res, next) => {
    try {
      const tenantId = resolveTenantId(req.headers["x-tenant-id"]);
      res.json(orderService.getOrder(tenantId, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/cancel", (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const reason = asNonEmptyString(body.reason);
      if (!reason || !VALID_CANCEL_REASONS.has(reason)) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "reason must be one of GUEST, APP, ITEM_SOLD_OUT, KITCHEN_DELAY, OTHER."
        );
      }
      const updated = orderService.cancelOrder(
        resolveTenantId(req.headers["x-tenant-id"]),
        String(req.params.id),
        reason as CancellationReason,
        asOptionalString(body.note)
      );
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
