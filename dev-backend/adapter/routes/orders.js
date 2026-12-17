/* =====================================================================
  Order route controllers
  ===================================================================== */

import {
  createOrder,
  payOrder,
  startPaymentAttempt,
  getPaymentAttempt,
  getPaymentAttemptQr,
  cancelPaymentAttempt,
  simulateCardPaymentAttempt,
  getEWalletDemoStatus,
  submitEWalletDemoResult,
  getCommittedReceipt,
  getOrderChecklists,
  getOrderStatusHistory,
  getKitchenQueue,
  listOrders,
  syncOfflineOperation,
  updateChecklist,
  updateOrder,
  voidOrder,
  refundOrder,
  rejectOrder
} from "../order-service.js";
import { forbiddenPublicOrderField } from "../validation.js";
import { fail, sendError } from "../server-helpers.js";
import { HttpError } from "../server-helpers.js";

const isRfc3339Utc = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) &&
  Number.isFinite(Date.parse(value));

export const createOrderHandler = async (req, res) => {
  try {
    const forbiddenField = forbiddenPublicOrderField(req.body || {});
    if (forbiddenField) throw new HttpError(400, `Order creation cannot set ${forbiddenField}.`);
    return res.status(201).json(await createOrder(req.body || {}));
  } catch (error) {
    return fail(res, error, 502, "Could not create the order.", "ORDER_CREATE_FAILED");
  }
};

export const offlineOperationHandler = async (req, res) => {
  try {
    const result = await syncOfflineOperation(req.body, req.user || null);
    return res.status(result.status === "OUTCOME_UNKNOWN" ? 202 : 200).json(result);
  } catch (error) {
    if (error instanceof HttpError) {
      return fail(res, error, 502, "Could not synchronize the offline operation.", "OFFLINE_SYNC_FAILED");
    }
    if (!Number.isInteger(error?.status) || error.status >= 500) {
      console.error("[offline-sync] ERPNext did not establish the operation outcome.");
      return sendError(
        res,
        503,
        "The operation outcome is unknown. Retry with the same operationId, deviceId, and payload.",
        {
          operationId: req.body?.operationId || null,
          deviceId: req.body?.deviceId || null,
          status: "OUTCOME_UNKNOWN",
          retryWithSameOperation: true
        },
        "OFFLINE_OUTCOME_UNKNOWN"
      );
    }
    return fail(res, error, 502, "Could not synchronize the offline operation.", "OFFLINE_SYNC_FAILED");
  }
};

export const listOrdersHandler = async (req, res) => {
  try {
    const query = req.query || {};
    const queryKeys = [
      "status",
      "createdFrom",
      "createdTo",
      "publicOrderNumber",
      "cursor",
      "limit"
    ];
    const allowedStatuses = new Set([
      "Awaiting Payment",
      "Awaiting Kitchen",
      "Preparing",
      "Ready",
      "Completed",
      "Voided",
      "Expired",
      "Rejected"
    ]);
    const hasValidTimestamp = (value) =>
      typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value));
    if (
      Object.keys(query).some((key) => !queryKeys.includes(key)) ||
      Object.values(query).some((value) => typeof value !== "string") ||
      (query.status !== undefined && !allowedStatuses.has(query.status)) ||
      (query.createdFrom !== undefined && !hasValidTimestamp(query.createdFrom)) ||
      (query.createdTo !== undefined && !hasValidTimestamp(query.createdTo)) ||
      (query.createdFrom !== undefined &&
        query.createdTo !== undefined &&
        Date.parse(query.createdFrom) >= Date.parse(query.createdTo)) ||
      (query.publicOrderNumber !== undefined &&
        (!query.publicOrderNumber.trim() || query.publicOrderNumber.length > 128)) ||
      (query.cursor !== undefined &&
        (!query.cursor || query.cursor.length > 512)) ||
      (query.limit !== undefined &&
        (!/^[1-9]\d*$/.test(query.limit) || Number(query.limit) > 50))
    ) {
      throw new HttpError(
        422,
        "Order query accepts only approved filters and cursor pagination.",
        {},
        "INVALID_REQUEST"
      );
    }

    const result = await listOrders(req.user, query);
    if (
      !result ||
      !Array.isArray(result.orders) ||
      !(result.next_cursor === null || typeof result.next_cursor === "string") ||
      (typeof result.next_cursor === "string" && result.next_cursor.length > 512)
    ) {
      throw new Error("ERPNext returned an invalid order query response.");
    }
    return res.json({
      orders: result.orders.map((order) => {
        const total = Number(order.total);
        const validItems = Array.isArray(order.items) &&
          order.items.length > 0 &&
          order.items.every((item) => {
            const rate = Number(item?.rate);
            const quantity = Number(item?.quantity);
            return (
              typeof item?.item_code === "string" &&
              item.item_code.trim() &&
              typeof item.item_name === "string" &&
              item.item_name.trim() &&
              item.rate != null &&
              Number.isFinite(rate) &&
              rate >= 0 &&
              item.quantity != null &&
              Number.isFinite(quantity) &&
              quantity > 0
            );
          });
        if (
          typeof order.order_id !== "string" ||
          !order.order_id ||
          typeof order.public_order_number !== "string" ||
          !order.public_order_number ||
          typeof order.display_order_number !== "string" ||
          !/^\d+$/.test(order.display_order_number) ||
          typeof order.status !== "string" ||
          !order.status ||
          typeof order.order_type !== "string" ||
          !order.order_type ||
          !isRfc3339Utc(order.created_at) ||
          order.total == null ||
          !Number.isFinite(total) ||
          typeof order.currency !== "string" ||
          !order.currency ||
          typeof order.payment_state !== "string" ||
          !order.payment_state ||
          !validItems
        ) {
          throw new Error("ERPNext returned an invalid order query projection.");
        }
        return {
          orderId: order.order_id,
          publicOrderNumber: order.public_order_number,
          displayOrderNumber: order.display_order_number,
          status: order.status,
          orderType: order.order_type,
          createdAt: order.created_at,
          total,
          currency: order.currency,
          paymentState: order.payment_state,
          items: order.items.map((item) => ({
            itemCode: item.item_code,
            itemName: item.item_name,
            quantity: Number(item.quantity),
            unitPrice: Number(item.rate)
          }))
        };
      }),
      nextCursor: result.next_cursor
    });
  } catch (error) {
    if (error?.status === 417) {
      return sendError(res, 422, "Order query is invalid.", {}, "INVALID_REQUEST");
    }
    return fail(res, error, 502, "Could not read orders.", "ORDERS_QUERY_FAILED");
  }
};

export const getOrderStatusHistoryHandler = async (req, res) => {
  try {
    const query = req.query || {};
    if (
      Object.keys(query).some((key) => !["cursor", "limit"].includes(key)) ||
      Object.values(query).some((value) => typeof value !== "string") ||
      (query.cursor !== undefined && (!query.cursor || query.cursor.length > 512)) ||
      (query.limit !== undefined &&
        (!/^[1-9]\d*$/.test(query.limit) || Number(query.limit) > 50))
    ) {
      throw new HttpError(
        422,
        "Order status history accepts only a valid cursor and a limit from 1 to 50.",
        {},
        "INVALID_REQUEST"
      );
    }
    const result = await getOrderStatusHistory(
      req.params.id,
      req.user,
      { cursor: query.cursor, limit: query.limit }
    );
    if (
      !result ||
      !Array.isArray(result.events) ||
      !(result.next_cursor === null || typeof result.next_cursor === "string") ||
      (typeof result.next_cursor === "string" && result.next_cursor.length > 512)
    ) {
      throw new Error("ERPNext returned an invalid order status history response.");
    }
    return res.json({
      events: result.events.map((event) => {
        if (
          typeof event.event_id !== "string" ||
          !event.event_id ||
          typeof event.status !== "string" ||
          !event.status ||
          !isRfc3339Utc(event.occurred_at_utc)
        ) {
          throw new Error("ERPNext returned an invalid order status history event.");
        }
        return {
          eventId: event.event_id,
          status: event.status,
          occurredAt: event.occurred_at_utc
        };
      }),
      nextCursor: result.next_cursor
    });
  } catch (error) {
    if (error?.status === 417) {
      return sendError(res, 422, "Order status history query is invalid.", {}, "INVALID_REQUEST");
    }
    return fail(
      res,
      error,
      502,
      "Could not read order status history.",
      "ORDER_STATUS_HISTORY_FAILED"
    );
  }
};

export const getKitchenQueueHandler = async (req, res) => {
  try {
    const query = req.query || {};
    if (
      Object.keys(query).some((key) => !["cursor", "limit"].includes(key)) ||
      (query.cursor !== undefined &&
        (typeof query.cursor !== "string" || !query.cursor || query.cursor.length > 512)) ||
      (query.limit !== undefined &&
        (typeof query.limit !== "string" ||
          !/^[1-9]\d*$/.test(query.limit) ||
          Number(query.limit) > 50))
    ) {
      throw new HttpError(
        422,
        "Kitchen queue accepts only a valid cursor and a limit from 1 to 50.",
        {},
        "KITCHEN_QUEUE_INVALID_QUERY"
      );
    }
    const queue = await getKitchenQueue(req.user, {
      cursor: query.cursor,
      limit: query.limit
    });
    return res.json({
      orders: (queue.orders || []).map((order) => {
        if (
          typeof order.display_order_number !== "string" ||
          !/^\d+$/.test(order.display_order_number)
        ) {
          throw new HttpError(502, "The Kitchen queue response is invalid.");
        }
        return {
          orderId: order.order_id,
          publicOrderNumber: order.public_order_number,
          displayOrderNumber: order.display_order_number,
          status: order.status,
          orderType: order.order_type,
          createdAt: order.created_at,
          items: (order.items || []).map((item) => ({
            itemCode: item.item_code,
            itemName: item.item_name,
            quantity: item.quantity,
            checklists: (item.checklists || []).map((checklist) => ({
              id: checklist.id,
              taskLabel: checklist.task_label,
              isRequired: Boolean(checklist.is_required),
              isComplete: Boolean(checklist.is_complete),
              position: Number(checklist.position) || 0
            }))
          }))
        };
      }),
      nextCursor: queue.next_cursor || null
    });
  } catch (error) {
    return fail(res, error, 502, "Could not read the Kitchen queue.", "KITCHEN_QUEUE_UNAVAILABLE");
  }
};

export const payOrderHandler = async (req, res) => {
  try {
    return res.json(await payOrder(req.body || {}, req.user));
  } catch (error) {
    return fail(res, error, 502, "Could not record the payment.", "PAYMENT_RECORD_FAILED");
  }
};

export const startPaymentAttemptHandler = async (req, res) => {
  try {
    const body = req.body || {};
    if (
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => ![
        "method",
        "idempotencyKey",
        "discountType",
        "discountId",
        "discountIdVerified"
      ].includes(key)) ||
      (body.discountType !== undefined && typeof body.discountType !== "string") ||
      (body.discountId !== undefined && typeof body.discountId !== "string") ||
      (body.discountIdVerified !== undefined && typeof body.discountIdVerified !== "boolean")
    ) {
      throw new HttpError(
        400,
        "Only payment method, idempotency, and approved discount fields are accepted."
      );
    }
    const result = await startPaymentAttempt(req.params.id, body, req.user);
    const { replayed, ...response } = result;
    return res.status(replayed ? 200 : 201).json(response);
  } catch (error) {
    return fail(res, error, 502, "Could not start the simulated payment attempt.", "PAYMENT_ATTEMPT_CREATE_FAILED");
  }
};

export const getPaymentAttemptQrHandler = async (req, res) => {
  try {
    if (Object.keys(req.body || {}).length) {
      throw new HttpError(400, "No request body is accepted when generating a payment QR payload.");
    }
    return res.json(
      await getPaymentAttemptQr(req.params.id, req.params.attemptId, req.user)
    );
  } catch (error) {
    return fail(res, error, 502, "Could not generate the payment QR payload.", "PAYMENT_QR_FAILED");
  }
};

export const getPaymentAttemptHandler = async (req, res) => {
  try {
    return res.json(await getPaymentAttempt(req.params.id, req.params.attemptId, req.user));
  } catch (error) {
    return fail(res, error, 502, "Could not read the payment attempt.", "PAYMENT_ATTEMPT_READ_FAILED");
  }
};

export const cancelPaymentAttemptHandler = async (req, res) => {
  try {
    if (Object.keys(req.body || {}).length) {
      throw new HttpError(400, "No request body is accepted when cancelling a payment attempt.");
    }
    return res.json(await cancelPaymentAttempt(req.params.id, req.params.attemptId, req.user));
  } catch (error) {
    return fail(res, error, 502, "Could not cancel the payment attempt.", "PAYMENT_ATTEMPT_CANCEL_FAILED");
  }
};

export const simulateCardPaymentAttemptHandler = async (req, res) => {
  try {
    if (Object.keys(req.body || {}).length) {
      throw new HttpError(400, "The Card simulator does not accept a client-supplied result.");
    }
    return res.json(await simulateCardPaymentAttempt(req.params.id, req.params.attemptId, req.user));
  } catch (error) {
    return fail(res, error, 502, "Could not simulate the Card terminal result.", "CARD_SIMULATION_FAILED");
  }
};

export const submitEWalletDemoResultHandler = async (req, res) => {
  try {
    const body = req.body || {};
    if (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) {
      throw new HttpError(400, "No request body is accepted for an E-Wallet result.");
    }
    const authorization = String(req.get("authorization") || "");
    const capability = /^EWalletCapability ([a-f0-9]{64})$/.exec(authorization)?.[1];
    if (!capability) {
      throw new HttpError(
        401,
        "Capability is missing or invalid",
        {},
        "INVALID_CAPABILITY"
      );
    }
    return res.json(await submitEWalletDemoResult(req.params.attemptId, capability));
  } catch (error) {
    return fail(res, error, 502, "Could not submit the simulated E-Wallet result.", "EWALLET_RESULT_FAILED");
  }
};

export const getEWalletDemoStatusHandler = async (req, res) => {
  try {
    if (Object.keys(req.body || {}).length) {
      throw new HttpError(400, "No request body is accepted when reading an E-Wallet status.");
    }
    const authorization = String(req.get("authorization") || "");
    const capability = /^EWalletCapability ([a-f0-9]{64})$/.exec(authorization)?.[1];
    if (!capability) {
      throw new HttpError(401, "Capability is missing or invalid", {}, "INVALID_CAPABILITY");
    }
    return res.json(await getEWalletDemoStatus(req.params.attemptId, capability));
  } catch (error) {
    return fail(res, error, 502, "Could not read the E-Wallet payment status.", "EWALLET_STATUS_FAILED");
  }
};

export const receiptHandler = async (req, res) => {
  try {
    return res.json(await getCommittedReceipt(req.params.id, req.user));
  } catch (error) {
    return fail(res, error, 502, "Could not retrieve the committed receipt.", "RECEIPT_READ_FAILED");
  }
};

export const updateOrderHandler = async (req, res) => {
  try {
    return res.json({ order: await updateOrder(req.params.id, req.body || {}, req.user) });
  } catch (error) {
    return fail(res, error, 502, "Could not update the order.", "ORDER_UPDATE_FAILED");
  }
};

function validateTransitionBody(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !["reason", "idempotencyKey"].includes(key)) ||
    Object.keys(body).length !== 2 ||
    typeof body.reason !== "string" ||
    !body.reason.trim() ||
    body.reason.trim().length > 500 ||
    typeof body.idempotencyKey !== "string" ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(body.idempotencyKey)
  ) {
    throw new HttpError(
      422,
      "A reason from 1 to 500 characters and a valid idempotencyKey are required.",
      {},
      "ORDER_TRANSITION_INVALID_REQUEST"
    );
  }
  return { reason: body.reason.trim(), idempotencyKey: body.idempotencyKey };
}

export const voidOrderHandler = async (req, res) => {
  try {
    const body = validateTransitionBody(req.body);
    return res.json(await voidOrder(req.params.id, body, req.user));
  } catch (error) {
    return fail(res, error, 502, "Could not void the order.", "ORDER_VOID_FAILED");
  }
};

export const refundOrderHandler = async (req, res) => {
  try {
    const body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 3 ||
      Object.keys(body).some((key) => !["reason", "idempotencyKey", "confirmFullRefund"].includes(key)) ||
      typeof body.reason !== "string" ||
      !body.reason.trim() ||
      body.reason.trim().length > 500 ||
      typeof body.idempotencyKey !== "string" ||
      !/^[A-Za-z0-9._:-]{8,128}$/.test(body.idempotencyKey) ||
      body.confirmFullRefund !== true
    ) {
      throw new HttpError(
        422,
        "A reason, valid idempotencyKey, and explicit full-refund confirmation are required.",
        {},
        "ORDER_REFUND_INVALID_REQUEST"
      );
    }
    return res.json({
      order: await refundOrder(req.params.id, body, req.user)
    });
  } catch (error) {
    return fail(res, error, 502, "Could not refund the completed order.", "ORDER_REFUND_FAILED");
  }
};

export const rejectOrderHandler = async (req, res) => {
  try {
    const body = validateTransitionBody(req.body);
    return res.json(await rejectOrder(req.params.id, body, req.user));
  } catch (error) {
    return fail(res, error, 502, "Could not reject the order.", "ORDER_REJECT_FAILED");
  }
};

export const getOrderChecklistsHandler = async (req, res) => {
  try {
    return res.json({
      checklists: (await getOrderChecklists(req.params.id, req.user)).map(toChecklist)
    });
  } catch (error) {
    return fail(res, error, 502, "Could not read Kitchen checklists.", "CHECKLIST_READ_FAILED");
  }
};

export const updateChecklistHandler = async (req, res) => {
  try {
    const body = req.body;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(body, "isComplete") ||
      typeof body.isComplete !== "boolean"
    ) {
      throw new HttpError(
        422,
        "Only a boolean isComplete value is accepted.",
        {},
        "CHECKLIST_INVALID_REQUEST"
      );
    }
    const result = await updateChecklist(
      req.params.id,
      req.params.checklistId,
      body.isComplete,
      req.user
    );
    return res.json({ checklist: toChecklist(result) });
  } catch (error) {
    return fail(res, error, 502, "Could not update the Kitchen checklist.", "CHECKLIST_UPDATE_FAILED");
  }
};

function toChecklist(task) {
  return {
    id: task.id,
    orderId: task.sales_order,
    salesOrderItemId: task.sales_order_item,
    itemCode: task.item_code,
    itemName: task.item_name,
    taskLabel: task.task_label,
    isRequired: Boolean(task.is_required),
    isComplete: Boolean(task.is_complete),
    position: Number(task.position) || 0
  };
}
