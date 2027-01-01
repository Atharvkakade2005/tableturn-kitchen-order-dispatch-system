import crypto from "node:crypto";
import {
  INITIAL_SOLD_OUT_BASES,
  SEED_BRANDS,
  SEED_MENU_ITEMS,
  SEED_OUTLETS,
} from "../data/seedCatalog.js";
import {
  AppError,
  CancellationReason,
  CatalogBrand,
  CatalogMenuItem,
  CatalogOutlet,
  CreateOrderInput,
  OrderChannel,
  OrderItemRecord,
  OrderRecord,
  OrderStatus,
} from "../types/order.js";

import { KitchenEventLog } from "./kitchenEventLog.js";

const APP_CHANNELS: ReadonlySet<OrderChannel> = new Set(["APP_1", "APP_2"]);
const PACKING_BUFFER_MIN = 3; // BRD §11 #1: placedAt + MAX(item.prepTimeMin) + 3 min packing
const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PLACED",
  "IN_PREP",
  "READY_TO_PACK",
  "PACKED",
]);

export function maskHandoverCode(code: string): string {
  return `**${code.slice(-2)}`;
}

export function generateHandoverCode(): string {
  return String(crypto.randomInt(1000, 10000));
}

export function calculateIncludedGstPaise(inclusiveSubtotalPaise: number, gstRate = 0.05): number {
  return Math.round(inclusiveSubtotalPaise - inclusiveSubtotalPaise / (1 + gstRate));
}

export interface OrderServiceDependencies {
  outlets?: CatalogOutlet[];
  brands?: CatalogBrand[];
  menuItems?: CatalogMenuItem[];
  soldOutBases?: Array<{ outletId: string; baseId: string }>;
  pausedBrands?: Array<{ outletId: string; brandId: string }>;
  eventLog?: KitchenEventLog;
  now?: () => Date;
}

export class OrderService {
  private outlets: Map<string, CatalogOutlet>;
  private brands: Map<string, CatalogBrand>;
  private menuItems: Map<string, CatalogMenuItem>;
  private soldOutBases: Set<string>;
  private pausedBrands: Set<string>;
  private eventLog?: KitchenEventLog;
  private orders: Map<string, OrderRecord> = new Map();
  private appOrderIndex: Map<string, string> = new Map();
  private idempotencyIndex: Map<string, string> = new Map();
  private closedDays: Map<string, { closedAt: string; closedBy: string | null }> = new Map();
  private orderSeq = 1000;
  private now: () => Date;

  constructor(deps: OrderServiceDependencies = {}) {
    this.outlets = new Map((deps.outlets ?? SEED_OUTLETS).map((o) => [o.id, o]));
    this.brands = new Map((deps.brands ?? SEED_BRANDS).map((b) => [b.id, b]));
    this.menuItems = new Map((deps.menuItems ?? SEED_MENU_ITEMS).map((m) => [m.id, m]));
    this.soldOutBases = new Set(
      (deps.soldOutBases ?? INITIAL_SOLD_OUT_BASES).map((s) => `${s.outletId}::${s.baseId}`)
    );
    this.pausedBrands = new Set(
      (deps.pausedBrands ?? []).map((p) => `${p.outletId}::${p.brandId}`)
    );
    this.eventLog = deps.eventLog;
    this.now = deps.now ?? (() => new Date());
  }

  public getCatalog(tenantId: string) {
    return {
      outlets: [...this.outlets.values()].filter((o) => o.tenantId === tenantId),
      brands: [...this.brands.values()].filter((b) => b.tenantId === tenantId),
      items: [...this.menuItems.values()].filter((m) => m.tenantId === tenantId && m.isLive),
    };
  }

  public setBaseSoldOut(tenantId: string, outletId: string, baseId: string, soldOut: boolean): void {
    const outlet = this.outlets.get(outletId);
    if (!outlet || outlet.tenantId !== tenantId) {
      throw new AppError(404, "OUTLET_NOT_FOUND", "Outlet not found.");
    }
    const key = `${outletId}::${baseId}`;
    if (soldOut) this.soldOutBases.add(key);
    else this.soldOutBases.delete(key);
    this.eventLog?.publish({
      tenantId,
      outletId,
      stationId: null, // Broadcast to all stations in the outlet
      type: "BASE_SOLD_OUT",
      entityId: baseId,
      payload: { baseId, soldOut },
    });
  }

  public isDayClosed(tenantId: string, outletId: string, date: string): boolean {
    return this.closedDays.has(`${tenantId}::${outletId}::${date}`);
  }

  public closeDay(
    tenantId: string,
    outletId: string,
    date: string,
    closedBy?: string | null
  ): {
    tenantId: string;
    outletId: string;
    date: string;
    isClosed: true;
    alreadyClosed: boolean;
    closedAt: string;
    closedBy: string | null;
  } {
    const outlet = this.outlets.get(outletId);
    if (!outlet || outlet.tenantId !== tenantId) {
      throw new AppError(404, "OUTLET_NOT_FOUND", "Outlet not found.");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new AppError(400, "INVALID_DATE", "date must be in YYYY-MM-DD format.");
    }
    const key = `${tenantId}::${outletId}::${date}`;
    const existing = this.closedDays.get(key);
    if (existing) {
      return {
        tenantId,
        outletId,
        date,
        isClosed: true,
        alreadyClosed: true,
        closedAt: existing.closedAt,
        closedBy: existing.closedBy,
      };
    }
    const meta = { closedAt: this.now().toISOString(), closedBy: closedBy?.trim() || null };
    this.closedDays.set(key, meta);
    return {
      tenantId,
      outletId,
      date,
      isClosed: true,
      alreadyClosed: false,
      closedAt: meta.closedAt,
      closedBy: meta.closedBy,
    };
  }

  public createOrder(input: CreateOrderInput): OrderRecord {
    // 1. Multi-tenant isolation: cross-tenant lookups return 404 (never 403)
    const outlet = this.outlets.get(input.outletId);
    if (!outlet || outlet.tenantId !== input.tenantId) {
      throw new AppError(404, "OUTLET_NOT_FOUND", "Outlet not found.");
    }
    const brand = this.brands.get(input.brandId);
    if (!brand || brand.tenantId !== input.tenantId) {
      throw new AppError(404, "BRAND_NOT_FOUND", "Brand not found.");
    }

    // 2. Idempotency replay protection
    if (input.idempotencyKey?.trim()) {
      const existingId = this.idempotencyIndex.get(`${input.tenantId}::${input.idempotencyKey.trim()}`);
      if (existingId) {
        const existing = this.orders.get(existingId);
        if (existing) return existing;
      }
    }

    // 3. Brand-day pause check (BRD R2) & closed-day freeze check (Week 4 immutability)
    const businessDate = this.now().toISOString().slice(0, 10);
    if (this.isDayClosed(input.tenantId, input.outletId, businessDate)) {
      throw new AppError(
        409,
        "DAY_CLOSED",
        `${outlet.name} business day ${businessDate} is closed and cannot accept new orders.`
      );
    }
    if (this.pausedBrands.has(`${input.outletId}::${input.brandId}`)) {
      throw new AppError(409, "BRAND_PAUSED", `${brand.name} is paused at ${outlet.name} for today.`);
    }

    // 4. Channel-specific validation
    const isApp = APP_CHANNELS.has(input.channel);
    if (input.channel === "TABLE_QR" && !input.tableCode?.trim()) {
      throw new AppError(400, "TABLE_CODE_REQUIRED", "tableCode is required for TABLE_QR orders.");
    }
    if (isApp) {
      if (!input.appOrderNumber?.trim()) {
        throw new AppError(400, "APP_ORDER_NUMBER_REQUIRED", "appOrderNumber is required for app orders.");
      }
      const dedupeKey = `${input.tenantId}::${input.channel}::${input.appOrderNumber.trim()}`;
      if (this.appOrderIndex.has(dedupeKey)) {
        throw new AppError(
          409,
          "DUPLICATE_APP_ORDER",
          `Duplicate ${input.channel} order number: ${input.appOrderNumber.trim()}.`
        );
      }
    }
    if (!input.items.length) {
      throw new AppError(400, "EMPTY_ORDER", "At least one order item is required.");
    }

    // 5. Authoritative server-side total calculation (never trusts client prices/totals)
    const orderId = crypto.randomUUID();
    const orderItems: OrderItemRecord[] = [];
    let subtotalPaise = 0;
    let maxPrepTimeMin = 0;

    for (const line of input.items) {
      if (!Number.isInteger(line.qty) || line.qty <= 0) {
        throw new AppError(400, "INVALID_QTY", "Item quantity must be a positive integer.");
      }

      const menuItem = this.menuItems.get(line.menuItemId);
      if (!menuItem || menuItem.tenantId !== input.tenantId) {
        throw new AppError(404, "MENU_ITEM_NOT_FOUND", `Menu item ${line.menuItemId} not found.`);
      }
      if (menuItem.brandId !== input.brandId) {
        throw new AppError(400, "CROSS_BRAND_ITEM", `Item ${menuItem.name} does not belong to ${brand.name}.`);
      }
      if (!menuItem.isLive) {
        throw new AppError(409, "ITEM_NOT_LIVE", `Item ${menuItem.name} is not active.`);
      }

      // Per-kitchen sold-out check (C-07): HSR sold-out never blocks Whitefield
      const soldOutBase = menuItem.baseIds.find((bId) =>
        this.soldOutBases.has(`${input.outletId}::${bId}`)
      );
      if (soldOutBase) {
        throw new AppError(409, "BASE_SOLD_OUT", `${menuItem.name} is sold out at ${outlet.name}.`);
      }

      const baseUnitPricePaise = this.resolveBasePricePaise(menuItem, input.outletId, isApp);

      let portionCode: string | null = null;
      let portionLabel: string | null = null;
      let portionDeltaPaise = 0;
      if (line.portionCode) {
        const portion = menuItem.portions.find((p) => p.code === line.portionCode);
        if (!portion) {
          throw new AppError(400, "INVALID_PORTION", `Invalid portion '${line.portionCode}' for ${menuItem.name}.`);
        }
        portionCode = portion.code;
        portionLabel = portion.label;
        portionDeltaPaise = portion.priceDeltaPaise;
      }

      const selectedChoices: OrderItemRecord["selectedChoices"] = [];
      let choicesDeltaPaise = 0;
      for (const chId of line.choiceIds ?? []) {
        const choice = menuItem.choices.find((c) => c.id === chId);
        if (!choice) {
          throw new AppError(400, "INVALID_CHOICE", `Invalid choice '${chId}' for ${menuItem.name}.`);
        }
        selectedChoices.push({ id: choice.id, label: choice.label, extraPricePaise: choice.extraPricePaise });
        choicesDeltaPaise += choice.extraPricePaise;
      }

      const unitPricePaise = baseUnitPricePaise + portionDeltaPaise + choicesDeltaPaise;
      const lineTotalPaise = unitPricePaise * line.qty;
      subtotalPaise += lineTotalPaise;
      maxPrepTimeMin = Math.max(maxPrepTimeMin, menuItem.prepTimeMin);

      orderItems.push({
        id: crypto.randomUUID(),
        orderId,
        menuItemId: menuItem.id,
        brandId: brand.id,
        sku: menuItem.sku,
        itemName: menuItem.name,
        qty: line.qty,
        portionCode,
        portionLabel,
        selectedChoices,
        baseUnitPricePaise,
        unitPricePaise,
        lineTotalPaise,
        vegStatus: menuItem.vegStatus,
        packagingCode: menuItem.packagingCode,
        isHot: menuItem.isHot,
        reheatFlag: false,
      });
    }

    const placedAt = this.now();
    const promisedReadyAt =
      isApp && input.appPromisedAt
        ? new Date(input.appPromisedAt)
        : new Date(placedAt.getTime() + (maxPrepTimeMin + PACKING_BUFFER_MIN) * 60_000);

    if (Number.isNaN(promisedReadyAt.getTime())) {
      throw new AppError(400, "INVALID_PROMISED_TIME", "appPromisedAt must be a valid ISO timestamp.");
    }

    const handoverCode =
      isApp && input.handoverCode && /^\d{4}$/.test(input.handoverCode)
        ? input.handoverCode
        : generateHandoverCode();

    const gstIncludedPaise = isApp ? 0 : calculateIncludedGstPaise(subtotalPaise, 0.05);
    const totalPaise = subtotalPaise;

    this.orderSeq += 1;
    const orderNumber = `${brand.slug.slice(0, 2).toUpperCase()}-${this.orderSeq}`;
    const timestamp = placedAt.toISOString();

    const record: OrderRecord = {
      id: orderId,
      orderNumber,
      tenantId: input.tenantId,
      outletId: outlet.id,
      brandId: brand.id,
      channel: input.channel,
      pricingTier: isApp ? "APP" : "OWN_SITE",
      status: "PLACED",
      tableCode: input.tableCode?.trim() || null,
      captainName: input.captainName?.trim() || null,
      customerName: input.customerName?.trim() || null,
      appSource: isApp ? (input.channel as "APP_1" | "APP_2") : null,
      appOrderNumber: isApp ? input.appOrderNumber!.trim() : null,
      idempotencyKey: input.idempotencyKey?.trim() || null,
      handoverCode,
      maskedHandoverCode: maskHandoverCode(handoverCode),
      subtotalPaise,
      gstIncludedPaise,
      totalPaise,
      promisedReadyAt: promisedReadyAt.toISOString(),
      delayStatus: "ON_TIME",
      items: orderItems,
      cancelledReason: null,
      cancelledNote: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.orders.set(orderId, record);
    if (isApp) {
      this.appOrderIndex.set(`${input.tenantId}::${input.channel}::${input.appOrderNumber!.trim()}`, orderId);
    }
    if (record.idempotencyKey) {
      this.idempotencyIndex.set(`${input.tenantId}::${record.idempotencyKey}`, orderId);
    }
    this.eventLog?.publish({
      tenantId: input.tenantId,
      outletId: outlet.id,
      stationId: null,
      type: "TASK_CREATED",
      entityId: record.id,
      payload: {
        orderId: record.id,
        orderNumber: record.orderNumber,
        brandId: record.brandId,
        channel: record.channel,
        promisedReadyAt: record.promisedReadyAt,
        itemCount: record.items.length,
      },
    });
    return record;
  }

  public getOrder(tenantId: string, orderId: string): OrderRecord {
    const order = this.orders.get(orderId);
    if (!order || order.tenantId !== tenantId) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    }
    return order;
  }

  public listOrders(
    tenantId: string,
    filters: { outletId?: string; brandId?: string; channel?: OrderChannel; status?: OrderStatus } = {}
  ): OrderRecord[] {
    return [...this.orders.values()]
      .filter((o) => {
        if (o.tenantId !== tenantId) return false;
        if (filters.outletId && o.outletId !== filters.outletId) return false;
        if (filters.brandId && o.brandId !== filters.brandId) return false;
        if (filters.channel && o.channel !== filters.channel) return false;
        if (filters.status && o.status !== filters.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public cancelOrder(
    tenantId: string,
    orderId: string,
    reason: CancellationReason,
    note?: string
  ): OrderRecord {
    const order = this.getOrder(tenantId, orderId);
    const businessDate = order.createdAt.slice(0, 10);
    if (this.isDayClosed(tenantId, order.outletId, businessDate)) {
      throw new AppError(
        409,
        "DAY_CLOSED",
        `Business day ${businessDate} is closed; order ${order.orderNumber} cannot be modified.`
      );
    }
    if (!CANCELLABLE_STATUSES.has(order.status)) {
      throw new AppError(409, "ILLEGAL_STATE_TRANSITION", `Cannot cancel order in state ${order.status}.`);
    }
    if (reason === "OTHER" && !note?.trim()) {
      throw new AppError(400, "CANCEL_NOTE_REQUIRED", "A note is required when reason is OTHER.");
    }
    order.status = "CANCELLED";
    order.cancelledReason = reason;
    order.cancelledNote = note?.trim() || null;
    order.updatedAt = this.now().toISOString();
    this.eventLog?.publish({
      tenantId,
      outletId: order.outletId,
      stationId: null,
      type: "ORDER_CANCELLED",
      entityId: order.id,
      payload: { orderNumber: order.orderNumber, reason, note: order.cancelledNote },
    });
    return order;
  }

  private resolveBasePricePaise(item: CatalogMenuItem, outletId: string, isApp: boolean): number {
    if (isApp) {
      const override = item.outletAppPrices?.[outletId];
      const appPrice = override !== undefined ? override : item.appPricePaise;
      if (appPrice === null || appPrice === undefined) {
        throw new AppError(422, "APP_PRICE_MISSING", `App price is pending correction for ${item.name}.`);
      }
      return appPrice;
    }
    return item.outletOwnPrices?.[outletId] ?? item.ownPricePaise;
  }
}
