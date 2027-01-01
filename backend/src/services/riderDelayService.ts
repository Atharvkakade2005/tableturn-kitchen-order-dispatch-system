import { OrderRecord } from "../types/order.js";
import { KitchenEventLog } from "./kitchenEventLog.js";

export const REHEAT_THRESHOLD_MIN = 15; // C-06: >15 min late marks hot items as RE-HEAT (not recook)
export const ESCALATE_THRESHOLD_MIN = 30; // C-06: >30 min late escalates to Shift Lead decision

export interface RiderDelayEvaluation {
  orderId: string;
  orderNumber: string;
  delayMinutes: number;
  previousStatus: OrderRecord["delayStatus"];
  newStatus: OrderRecord["delayStatus"];
  reheatedItemIds: string[];
  changed: boolean;
}

/**
 * Evaluates rider-delay rules per Ananya Rao #4 (SDD v1.4 §4.4, C-06) using interim
 * Option A timer start (`promisedReadyAt`, P-04).
 *
 * - <= 15 min: ON_TIME (no changes)
 * - > 15 min and <= 30 min: REHEAT_DUE -> sets `reheatFlag = true` on HOT items only (cold excluded)
 * - > 30 min: SHIFT_LEAD_ESCALATED -> hot items stay flagged for re-heat, Shift Lead decides next action
 */
export function evaluateRiderDelay(
  order: OrderRecord,
  now: Date = new Date(),
  eventLog?: KitchenEventLog
): RiderDelayEvaluation {
  const previousStatus = order.delayStatus;

  if (order.status === "HANDED_OVER" || order.status === "CANCELLED") {
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      delayMinutes: 0,
      previousStatus,
      newStatus: previousStatus,
      reheatedItemIds: [],
      changed: false,
    };
  }

  const promisedMs = new Date(order.promisedReadyAt).getTime();
  const delayMinutes = Math.max(0, Math.floor((now.getTime() - promisedMs) / 60_000));

  const rank: Record<OrderRecord["delayStatus"], number> = {
    ON_TIME: 0,
    REHEAT_DUE: 1,
    SHIFT_LEAD_ESCALATED: 2,
  };

  let newStatus: OrderRecord["delayStatus"] = previousStatus;
  if (delayMinutes > ESCALATE_THRESHOLD_MIN && rank[newStatus] < 2) {
    newStatus = "SHIFT_LEAD_ESCALATED";
  } else if (delayMinutes > REHEAT_THRESHOLD_MIN && rank[newStatus] < 1) {
    newStatus = "REHEAT_DUE";
  }

  const reheatedItemIds: string[] = [];
  if (newStatus !== "ON_TIME") {
    for (const item of order.items) {
      if (item.isHot && !item.reheatFlag) {
        item.reheatFlag = true;
        reheatedItemIds.push(item.id);
      }
    }
  }

  const changed = newStatus !== previousStatus || reheatedItemIds.length > 0;
  if (changed) {
    order.delayStatus = newStatus;
    order.updatedAt = now.toISOString();

    eventLog?.publish({
      tenantId: order.tenantId,
      outletId: order.outletId,
      stationId: null,
      type: "PROMISED_TIME_CHANGED",
      entityId: order.id,
      payload: {
        orderNumber: order.orderNumber,
        delayMinutes,
        delayStatus: newStatus,
        reheatedItemIds,
      },
    });
  }

  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    delayMinutes,
    previousStatus,
    newStatus,
    reheatedItemIds,
    changed,
  };
}
