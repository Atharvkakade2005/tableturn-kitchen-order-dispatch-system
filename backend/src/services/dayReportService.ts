import { AppError, OrderChannel, OrderRecord } from "../types/order.js";
import { OrderService } from "./orderService.js";

export interface BrandDaySummary {
  brandId: string;
  brandName: string;
  orderCount: number;
  cancelledCount: number;
  lateOrdersCount: number;
  totalSalesPaise: number;
  salesByChannelPaise: Partial<Record<OrderChannel, number>>;
  avgPromisedPrepMinutes: number;
}

export interface DayReportResponse {
  tenantId: string;
  outletId: string;
  outletName: string;
  date: string; // YYYY-MM-DD (UTC)
  isClosed: boolean;
  totals: {
    orderCount: number;
    cancelledCount: number;
    lateOrdersCount: number;
    totalSalesPaise: number;
    salesByChannelPaise: Partial<Record<OrderChannel, number>>;
  };
  brands: BrandDaySummary[];
}

export interface GroupDayReportResponse {
  tenantId: string;
  date: string;
  allOutletsClosed: boolean;
  totals: DayReportResponse["totals"];
  outlets: DayReportResponse[];
}

function isValidIsoDate(dateStr: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

/**
 * Generates the daily summary report per kitchen & brand (BRD R23 / SDD v1.4 §6.5 & §10).
 * Fixes the v1.1 query typo (`date;=` -> `date=`) and enforces strict cross-tenant 404 isolation.
 */
export function buildDayReport(
  orderService: OrderService,
  tenantId: string,
  outletId: string,
  date: string
): DayReportResponse {
  if (!isValidIsoDate(date)) {
    throw new AppError(400, "INVALID_DATE", "date must be in YYYY-MM-DD format.");
  }

  const catalog = orderService.getCatalog(tenantId);
  const outlet = catalog.outlets.find((o) => o.id === outletId);
  if (!outlet) {
    throw new AppError(404, "OUTLET_NOT_FOUND", "Outlet not found.");
  }

  const brandNames = new Map(catalog.brands.map((b) => [b.id, b.name]));
  const orders = orderService
    .listOrders(tenantId, { outletId })
    .filter((o) => o.createdAt.slice(0, 10) === date);

  const brandBuckets = new Map<
    string,
    {
      summary: BrandDaySummary;
      prepMinutesSum: number;
      activeCount: number;
    }
  >();

  const totals: DayReportResponse["totals"] = {
    orderCount: 0,
    cancelledCount: 0,
    lateOrdersCount: 0,
    totalSalesPaise: 0,
    salesByChannelPaise: {},
  };

  for (const order of orders) {
    const bucket = getOrCreateBucket(brandBuckets, order, brandNames.get(order.brandId) ?? order.brandId);

    if (order.status === "CANCELLED") {
      bucket.summary.cancelledCount += 1;
      totals.cancelledCount += 1;
      continue;
    }

    bucket.summary.orderCount += 1;
    bucket.summary.totalSalesPaise += order.totalPaise;
    bucket.summary.salesByChannelPaise[order.channel] =
      (bucket.summary.salesByChannelPaise[order.channel] ?? 0) + order.totalPaise;

    totals.orderCount += 1;
    totals.totalSalesPaise += order.totalPaise;
    totals.salesByChannelPaise[order.channel] =
      (totals.salesByChannelPaise[order.channel] ?? 0) + order.totalPaise;

    if (order.delayStatus !== "ON_TIME") {
      bucket.summary.lateOrdersCount += 1;
      totals.lateOrdersCount += 1;
    }

    const promisedMs = new Date(order.promisedReadyAt).getTime();
    const placedMs = new Date(order.createdAt).getTime();
    const prepMin = Math.max(0, (promisedMs - placedMs) / 60_000);
    bucket.prepMinutesSum += prepMin;
    bucket.activeCount += 1;
  }

  const brands = [...brandBuckets.values()]
    .map(({ summary, prepMinutesSum, activeCount }) => ({
      ...summary,
      avgPromisedPrepMinutes:
        activeCount > 0 ? Math.round((prepMinutesSum / activeCount) * 10) / 10 : 0,
    }))
    .sort((a, b) => a.brandName.localeCompare(b.brandName));

  return {
    tenantId,
    outletId: outlet.id,
    outletName: outlet.name,
    date,
    isClosed: orderService.isDayClosed(tenantId, outlet.id, date),
    totals,
    brands,
  };
}

/**
 * Group-level daily summary across all outlets of a tenant (Week 4 requirement).
 */
export function buildGroupDayReport(
  orderService: OrderService,
  tenantId: string,
  date: string
): GroupDayReportResponse {
  if (!isValidIsoDate(date)) {
    throw new AppError(400, "INVALID_DATE", "date must be in YYYY-MM-DD format.");
  }

  const catalog = orderService.getCatalog(tenantId);
  const outlets = catalog.outlets.map((o) => buildDayReport(orderService, tenantId, o.id, date));

  const totals: DayReportResponse["totals"] = {
    orderCount: 0,
    cancelledCount: 0,
    lateOrdersCount: 0,
    totalSalesPaise: 0,
    salesByChannelPaise: {},
  };

  for (const report of outlets) {
    totals.orderCount += report.totals.orderCount;
    totals.cancelledCount += report.totals.cancelledCount;
    totals.lateOrdersCount += report.totals.lateOrdersCount;
    totals.totalSalesPaise += report.totals.totalSalesPaise;
    for (const [channel, amount] of Object.entries(report.totals.salesByChannelPaise)) {
      const ch = channel as OrderChannel;
      totals.salesByChannelPaise[ch] = (totals.salesByChannelPaise[ch] ?? 0) + (amount ?? 0);
    }
  }

  return {
    tenantId,
    date,
    allOutletsClosed: outlets.length > 0 && outlets.every((o) => o.isClosed),
    totals,
    outlets,
  };
}

function getOrCreateBucket(
  map: Map<string, { summary: BrandDaySummary; prepMinutesSum: number; activeCount: number }>,
  order: OrderRecord,
  brandName: string
) {
  let bucket = map.get(order.brandId);
  if (!bucket) {
    bucket = {
      summary: {
        brandId: order.brandId,
        brandName,
        orderCount: 0,
        cancelledCount: 0,
        lateOrdersCount: 0,
        totalSalesPaise: 0,
        salesByChannelPaise: {},
        avgPromisedPrepMinutes: 0,
      },
      prepMinutesSum: 0,
      activeCount: 0,
    };
    map.set(order.brandId, bucket);
  }
  return bucket;
}
