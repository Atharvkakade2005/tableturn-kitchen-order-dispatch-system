export type OrderChannel =
  | "COUNTER"
  | "CAPTAIN"
  | "TABLE_QR"
  | "ORDER_DESK"
  | "WEBSITE"
  | "PHONE"
  | "APP_1"
  | "APP_2";

export type OrderStatus =
  | "PLACED"
  | "IN_PREP"
  | "READY_TO_PACK"
  | "PACKED"
  | "HANDED_OVER"
  | "CANCELLED";

export type CancellationReason =
  | "GUEST"
  | "APP"
  | "ITEM_SOLD_OUT"
  | "KITCHEN_DELAY"
  | "OTHER";

export type VegStatus = "VEG" | "NON_VEG" | "EGG";

export interface CatalogChoice {
  id: string;
  label: string;
  extraPricePaise: number;
}

export interface CatalogPortion {
  code: string;
  label: string;
  priceDeltaPaise: number;
}

export interface CatalogMenuItem {
  id: string;
  tenantId: string;
  brandId: string;
  sku: string;
  name: string;
  vegStatus: VegStatus;
  ownPricePaise: number;
  appPricePaise: number | null;
  prepTimeMin: number;
  packagingCode: string | null;
  isHot: boolean;
  isLive: boolean;
  baseIds: string[];
  portions: CatalogPortion[];
  choices: CatalogChoice[];
  outletOwnPrices?: Record<string, number>;
  outletAppPrices?: Record<string, number | null>;
}

export interface CatalogOutlet {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
}

export interface CatalogBrand {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  colorHex: string;
}

export interface OrderItemInput {
  menuItemId: string;
  qty: number;
  portionCode?: string;
  choiceIds?: string[];
  // Any client-sent price/total fields are intentionally ignored; server calculates everything.
}

export interface CreateOrderInput {
  tenantId: string;
  outletId: string;
  brandId: string;
  channel: OrderChannel;
  items: OrderItemInput[];
  tableCode?: string;
  captainName?: string;
  customerName?: string;
  appOrderNumber?: string;
  appPromisedAt?: string;
  idempotencyKey?: string;
  handoverCode?: string;
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  menuItemId: string;
  brandId: string;
  sku: string;
  itemName: string;
  qty: number;
  portionCode: string | null;
  portionLabel: string | null;
  selectedChoices: Array<{ id: string; label: string; extraPricePaise: number }>;
  baseUnitPricePaise: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  vegStatus: VegStatus;
  packagingCode: string | null;
  isHot: boolean;
  reheatFlag: boolean;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  tenantId: string;
  outletId: string;
  brandId: string;
  channel: OrderChannel;
  pricingTier: "OWN_SITE" | "APP";
  status: OrderStatus;
  tableCode: string | null;
  captainName: string | null;
  customerName: string | null;
  appSource: "APP_1" | "APP_2" | null;
  appOrderNumber: string | null;
  idempotencyKey: string | null;
  handoverCode: string;
  maskedHandoverCode: string;
  subtotalPaise: number;
  gstIncludedPaise: number;
  totalPaise: number;
  promisedReadyAt: string;
  delayStatus: "ON_TIME" | "REHEAT_DUE" | "SHIFT_LEAD_ESCALATED";
  items: OrderItemRecord[];
  cancelledReason: CancellationReason | null;
  cancelledNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "AppError";
  }
}
