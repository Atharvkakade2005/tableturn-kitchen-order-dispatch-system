import express, { NextFunction, Request, Response } from "express";
import { SEED_OUTLETS } from "./data/seedCatalog.js";
import { createKitchenEventsRouter } from "./routes/kitchenEvents.js";
import { createOrdersRouter } from "./routes/orders.js";
import { createReportsRouter } from "./routes/reports.js";
import { KitchenEventLog } from "./services/kitchenEventLog.js";
import { OrderService } from "./services/orderService.js";
import { AppError } from "./types/order.js";

const app = express();
const PORT = process.env.PORT || 5000;
const kitchenEventLog = new KitchenEventLog({
  validOutlets: SEED_OUTLETS.map((o) => ({ id: o.id, tenantId: o.tenantId })),
});
const orderService = new OrderService({ eventLog: kitchenEventLog });

app.use(express.json());
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.CORS_ORIGIN || "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Tenant-Id");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "tableturn-backend",
  });
});

app.use("/api/v1/orders", createOrdersRouter(orderService, kitchenEventLog));
app.use("/api/v1/kitchen", createKitchenEventsRouter(kitchenEventLog));
app.use("/api/v1/reports", createReportsRouter(orderService));

app.use((_req, res) => {
  res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found." } });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
    return;
  }
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Unexpected server error." } });
});

app.listen(PORT, () => {
  console.log(`TableTurn backend running on port ${PORT}`);
});
