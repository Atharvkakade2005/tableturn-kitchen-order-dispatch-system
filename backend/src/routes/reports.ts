import { Router } from "express";
import { DEFAULT_TENANT_ID } from "../data/seedCatalog.js";
import { buildDayReport } from "../services/dayReportService.js";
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

  return router;
}
