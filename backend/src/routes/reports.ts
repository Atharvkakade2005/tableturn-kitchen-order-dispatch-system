import { Router } from "express";
import { DEFAULT_TENANT_ID } from "../data/seedCatalog.js";
import { buildDayReport, buildGroupDayReport } from "../services/dayReportService.js";
import { OrderService } from "../services/orderService.js";
import { AppError } from "../types/order.js";

function resolveTenantId(headerVal: string | string[] | undefined): string {
  if (typeof headerVal === "string" && headerVal.trim()) return headerVal.trim();
  return process.env.DEFAULT_TENANT_ID || DEFAULT_TENANT_ID;
}

export function createReportsRouter(orderService: OrderService): Router {
  const router = Router();

  // BRD R23 / SDD v1.4 §10 (fixed query param: `date=YYYY-MM-DD`)
  router.get("/day", (req, res, next) => {
    try {
      const outletId = typeof req.query.outletId === "string" ? req.query.outletId.trim() : "";
      const date =
        typeof req.query.date === "string" && req.query.date.trim()
          ? req.query.date.trim()
          : new Date().toISOString().slice(0, 10);

      if (!outletId) {
        throw new AppError(400, "VALIDATION_ERROR", "outletId query parameter is required.");
      }

      const report = buildDayReport(
        orderService,
        resolveTenantId(req.headers["x-tenant-id"]),
        outletId,
        date
      );
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  // Group-level daily summary across all outlets in the tenant
  router.get("/group/day", (req, res, next) => {
    try {
      const date =
        typeof req.query.date === "string" && req.query.date.trim()
          ? req.query.date.trim()
          : new Date().toISOString().slice(0, 10);
      const report = buildGroupDayReport(
        orderService,
        resolveTenantId(req.headers["x-tenant-id"]),
        date
      );
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  // Freeze/close a kitchen's business day so closed-day orders cannot change
  router.post("/day/close", (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const outletId = typeof body.outletId === "string" ? body.outletId.trim() : "";
      const date =
        typeof body.date === "string" && body.date.trim()
          ? body.date.trim()
          : new Date().toISOString().slice(0, 10);
      const closedBy = typeof body.closedBy === "string" ? body.closedBy.trim() : null;

      if (!outletId) {
        throw new AppError(400, "VALIDATION_ERROR", "outletId is required.");
      }

      const tenantId = resolveTenantId(req.headers["x-tenant-id"]);
      const result = orderService.closeDay(tenantId, outletId, date, closedBy);
      const snapshot = buildDayReport(orderService, tenantId, outletId, date);
      res.json({ ...result, snapshot });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
