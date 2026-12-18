import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, CreditCard, Minus, Plus, Printer, ReceiptText, RefreshCw, Search, ShoppingBag, Trash2, X } from "lucide-react";
import ConfirmDialog from "../../components/ui/ConfirmDialog.jsx";
import StaffLoginModal from "../../components/ui/StaffLoginModal.jsx";
import SegmentedToggle from "../../components/ui/SegmentedToggle.jsx";
import StaffHeader from "../../components/common/StaffHeader.jsx";
import { Auth, Menu, Orders } from "../../lib/api.js";
import { previewTotals, isValidDiscountId, toCents } from "../../lib/billing.js";
import { clockTime } from "../../lib/format.js";
import { useOrders } from "../../hooks/useOrders.js";
import { useToast } from "../../hooks/useToast.js";
import CardPaymentTerminal from "./CardPaymentTerminal.jsx";
import MoneyFlow from "./MoneyFlow.jsx";
import ProductCatalog from "./ProductCatalog.jsx";
import ReceiptContent from "./ReceiptContent.jsx";
import "./cashier.css";

const FILTERS = [
  { value: "active", label: "Active" },
  { value: "ready", label: "Ready" },
  { value: "all", label: "All" }
];

const PAYMENT_LABELS = {
  pending: "Awaiting payment",
  paid: "Paid",
  advance_confirmed: "Payment recorded",
  refunded: "Refunded",
  expired: "Expired",
  unknown: "Payment status unknown"
};

const FULFILLMENT_LABELS = {
  received: "Received",
  preparing: "Preparing",
  ready: "Ready",
  completed: "Completed",
  cancelled: "Cancelled",
  expired: "Expired"
};

const PAYMENT_BADGE_CLASS = {
  pending: "badge-pending",
  paid: "badge-paid",
  advance_confirmed: "badge-neutral",
  refunded: "badge-refunded",
  expired: "badge-cancelled"
};

const FULFILLMENT_BADGE_CLASS = {
  received: "badge-received",
  preparing: "badge-preparing",
  ready: "badge-ready",
  completed: "badge-completed",
  cancelled: "badge-cancelled",
  expired: "badge-cancelled"
};
const NEW_TICKET = "new-ticket";
const ALLOWED_ROLES = ["cashier"];
const SIMULATION_LABEL = "SIMULATED — NOT PROVIDER SETTLED";

function money(value) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(value || 0));
}

function formatOrderLabel(value) {
  return String(value || "").replace(/-/g, " ");
}

function badgeClass(map, value) {
  return `badge ${map[value] || "badge-neutral"}`;
}

function displayOrderNumber(order) {
  return `#${order.displayOrderNumber || order.publicOrderNumber || order.id}`;
}

function orderAccent(order) {
  if (order.paymentStatus === "refunded" || ["cancelled", "expired"].includes(order.fulfillmentStatus)) return "#dc2626";
  if (order.fulfillmentStatus === "completed") return "#737373";
  if (order.paymentStatus === "paid" || order.fulfillmentStatus === "ready") return "#059669";
  if (order.fulfillmentStatus === "preparing") return "#2563eb";
  return "#d97706";
}

function sameOrderItems(first, second) {
  if (first.length !== second.length) return false;
  const baseline = new Map(first.map((item) => [String(item.id), item]));
  return second.every((item) => {
    const original = baseline.get(String(item.id));
    return original
      && Number(original.quantity) === Number(item.quantity)
      && Number(original.price) === Number(item.price);
  });
}

function editCashInput(current, key) {
  if (key === "Clear") return "";
  if (key === "Backspace") return current.slice(0, -1);
  if (key === ".") {
    if (current.includes(".")) return current;
    return current ? `${current}.` : "0.";
  }
  if (!/^\d$/.test(key)) return current;

  const decimalIndex = current.indexOf(".");
  if (decimalIndex >= 0 && current.length - decimalIndex > 2) return current;
  if (current.length >= 12) return current;
  if (!current || current === "0") return key === "0" ? "0" : key;
  return `${current}${key}`;
}

function cashInputFromAmount(amount) {
  return (toCents(amount) / 100).toFixed(2);
}

function getErrorMessage(error, fallback) {
  if (typeof error?.message === "string") return error.message;
  if (typeof error?.message?.message === "string") return error.message.message;
  if (typeof error?.data?.error?.message === "string") return error.data.error.message;
  return fallback;
}

function createIdempotencyKey(prefix) {
  return globalThis.crypto?.randomUUID?.()
    || `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function getWalletDemoUrl(attempt, qrPayload) {
  let payload;
  try {
    payload = JSON.parse(qrPayload || "");
  } catch {
    throw new Error("The payment QR payload is invalid.");
  }
  if (
    payload?.attemptId !== attempt.attemptId
    || !/^[a-f0-9]{64}$/.test(String(payload?.capability || ""))
  ) {
    throw new Error("The payment QR payload does not match this attempt.");
  }

  const configuredBase = import.meta.env.VITE_CASHIER_PUBLIC_URL || window.location.origin;
  const baseUrl = new URL(configuredBase);
  if (!["http:", "https:"].includes(baseUrl.protocol)) {
    throw new Error("The Cashier demo URL must use HTTP or HTTPS.");
  }
  if (
    baseUrl.hostname === "localhost"
    || baseUrl.hostname.endsWith(".localhost")
    || baseUrl.hostname === "127.0.0.1"
    || baseUrl.hostname === "0.0.0.0"
    || baseUrl.hostname === "::1"
  ) {
    throw new Error("Set VITE_CASHIER_PUBLIC_URL to a LAN- or Tailscale-reachable Cashier address before displaying a QR.");
  }
  const url = new URL(`/pay/${encodeURIComponent(attempt.attemptId)}`, baseUrl.origin);
  url.hash = `capability=${encodeURIComponent(payload.capability)}`;
  return url.toString();
}

function demoReceiptResult(attempt) {
  return {
    ...attempt,
    payment_type: attempt.method,
    payment_status: "SIMULATED",
    simulated: true,
    simulation_label: SIMULATION_LABEL,
    gross_total: attempt.grossTotal ?? attempt.amount,
    vat_exempt_sales: attempt.vatExemptSales ?? 0,
    discount_amount: attempt.discountAmount ?? 0,
    discount_type: attempt.discountType || "NONE",
    discount_id_number: attempt.discountIdNumber || "",
    discount_id_verified: attempt.discountIdVerified === true,
    net_amount_payable: attempt.netAmountPayable ?? attempt.amount
  };
}

function receiptFromOrder(order) {
  const payment = order?.payment;
  if (!payment || !["paid", "refunded"].includes(order.paymentStatus)) return null;

  const orderId = String(order.id);
  const items = (order.items || []).map((item) => {
    const quantity = Number(item.quantity) || 0;
    const unitPrice = Number(item.price ?? item.unit_price) || 0;
    return {
      quantity,
      item_name: item.name || item.item_name || item.id,
      unit_price: unitPrice,
      subtotal: unitPrice * quantity
    };
  });

  return {
    ...payment,
    order_id: order.id,
    payment_status: "PAID",
    payment_type: payment.paymentType,
    cash_tendered: payment.cashTendered,
    change_due: payment.changeDue,
    receipt: {
      receipt_number: `R-${orderId}`,
      restaurant_name: "Crispy Haven",
      order_number: orderId,
      header: {
        restaurant_name: "Crispy Haven",
        branch: "Main Branch",
        date_time: order.paidAt || order.createdAt,
        order_number: orderId,
        cashier_name: payment.cashier || "Cashier",
        cashier_id: payment.cashierId || payment.cashier || ""
      },
      items,
      breakdown: {
        gross_total: payment.grossTotal ?? order.total ?? 0,
        vat_amount: payment.vatAmount ?? 0,
        vat_exempt_sales: payment.vatExemptAmount ?? 0,
        senior_pwd_discount: payment.discountAmount ?? 0,
        discount_type: payment.discountType || "NONE",
        discount_id_number: payment.discountIdNumber || "",
        net_amount_payable: payment.netAmountPayable ?? order.total ?? 0,
        payment_type: payment.paymentType || "",
        tendered_cash: payment.cashTendered ?? 0,
        change_due: payment.changeDue ?? 0
      }
    }
  };
}

export default function CashierApp() {
  const [user, setUser] = useState(Auth.user());
  const { orders, loading, error, refresh } = useOrders(Boolean(user) && ALLOWED_ROLES.includes(user.role));
  const { show } = useToast();
  const [filter, setFilter] = useState("active");
  const [orderSearch, setOrderSearch] = useState("");
  // Phones run a guided flow: order list -> order details -> payment (spec §6).
  const [mobileView, setMobileView] = useState("list");
  const [selectedId, setSelectedId] = useState(null);
  const [menu, setMenu] = useState([]);
  const [categories, setCategories] = useState([]);
  const [orderDrafts, setOrderDrafts] = useState({});
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuError, setMenuError] = useState("");
  const [cart, setCart] = useState([]);
  const [orderType, setOrderType] = useState("dine-in");
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [savingOrderChanges, setSavingOrderChanges] = useState(false);
  const [discountType, setDiscountType] = useState("NONE");
  const [discountId, setDiscountId] = useState("");
  const [discountIdVerified, setDiscountIdVerified] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState("Card");
  const [demoAttempt, setDemoAttempt] = useState(null);
  const [demoAttemptLoading, setDemoAttemptLoading] = useState(false);
  const [demoAttemptError, setDemoAttemptError] = useState("");
  const [cashInput, setCashInput] = useState("");
  const [showCardPayment, setShowCardPayment] = useState(false);
  const [paymentResult, setPaymentResult] = useState(null);
  const [receipts, setReceipts] = useState({});
  const [receiptPaperWidth, setReceiptPaperWidth] = useState(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState("");
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptTilt, setReceiptTilt] = useState({ x: 0, y: 0 });
  const receiptDrag = useRef(null);
  const receiptRequests = useRef(new Map());
  const receiptRef = useRef(null);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [action, setAction] = useState(null);
  const [voidDialogOpen, setVoidDialogOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [voidConfirmed, setVoidConfirmed] = useState(false);
  const [voidSubmitting, setVoidSubmitting] = useState(false);
  const [refundDialogOpen, setRefundDialogOpen] = useState(false);
  const [refundReason, setRefundReason] = useState("");
  const [refundConfirmed, setRefundConfirmed] = useState(false);
  const [refundSubmitting, setRefundSubmitting] = useState(false);
  const paymentAttempt = useRef(null);
  const voidAttempt = useRef(null);
  const refundAttempt = useRef(null);
  const voidDialogRef = useRef(null);
  const refundDialogRef = useRef(null);
  const menuRequest = useRef(null);
  const menuData = useRef([]);
  const categoryData = useRef([]);
  const pendingSelectedId = useRef(null);
  const demoAttemptRequest = useRef(false);
  const refreshOrdersRef = useRef(refresh);
  refreshOrdersRef.current = refresh;

  async function loadMenu(showLoading = !menuData.current.length) {
    if (menuRequest.current) return;
    const controller = new AbortController();
    menuRequest.current = controller;
    if (showLoading && !menuData.current.length) setMenuLoading(true);
    try {
      const result = await Menu.list(controller.signal);
      const nextMenu = Array.isArray(result?.menu) ? result.menu : [];
      const nextCategories = Array.isArray(result?.categories) ? result.categories : [];
      if (JSON.stringify(menuData.current) !== JSON.stringify(nextMenu)) {
        menuData.current = nextMenu;
        setMenu(nextMenu);
      }
      if (JSON.stringify(categoryData.current) !== JSON.stringify(nextCategories)) {
        categoryData.current = nextCategories;
        setCategories(nextCategories);
      }
      setMenuError("");
    } catch (err) {
      if (err?.name !== "AbortError") setMenuError(err?.message || "Unable to load the menu.");
    } finally {
      if (menuRequest.current === controller) {
        menuRequest.current = null;
        setMenuLoading(false);
      }
    }
  }

  useEffect(() => {
    if (!user || !ALLOWED_ROLES.includes(user.role)) return undefined;
    loadMenu(true);
    const timer = window.setInterval(loadMenu, 8000);
    return () => {
      window.clearInterval(timer);
      menuRequest.current?.abort();
      menuRequest.current = null;
    };
  }, [user]);

  useEffect(() => {
    if (selectedId === NEW_TICKET) return;
    if (!orders.length) {
      if (pendingSelectedId.current === selectedId) return;
      setSelectedId(null);
      return;
    }
    if (pendingSelectedId.current === selectedId) {
      const createdOrder = orders.find((order) =>
        String(order.id) === String(selectedId) ||
        String(order.publicOrderNumber) === String(selectedId)
      );
      if (createdOrder) {
        pendingSelectedId.current = null;
        if (String(createdOrder.id) !== String(selectedId)) {
          setSelectedId(String(createdOrder.id));
        }
        return;
      }
    }
    if (pendingSelectedId.current === selectedId) return;
    if (!selectedId || !orders.some((o) => String(o.id) === String(selectedId))) {
      setSelectedId(String(orders[0].id));
    }
  }, [orders, selectedId]);

  const selectedOrder = useMemo(
    () => orders.find((o) => String(o.id) === String(selectedId)) ?? null,
    [orders, selectedId]
  );
  const isCancelledOrder = ["cancelled", "expired"].includes(selectedOrder?.fulfillmentStatus);
  const isEditableOrder = selectedOrder?.paymentStatus === "pending" && !isCancelledOrder;
  const canVoidOrder = selectedOrder?.paymentStatus === "pending"
    && selectedOrder.fulfillmentStatus === "received"
    && !isCancelledOrder;
  const selectedOrderDraft = isEditableOrder
    ? orderDrafts[String(selectedOrder.id)] || null
    : null;
  const selectedItems = selectedOrderDraft?.items || selectedOrder?.items || [];
  const hasLocalOrderEdits = Boolean(selectedOrderDraft
    && !sameOrderItems(selectedOrder.items || [], selectedOrderDraft.items));
  const selectedItemsTotal = selectedItems.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0),
    0
  );
  const visibleOrders = useMemo(() => {
    const queue = filter === "all"
      ? orders
      : filter === "ready"
        ? orders.filter((order) => order.paymentStatus === "paid" && order.fulfillmentStatus === "ready")
        : orders.filter((order) =>
          order.paymentStatus === "pending" &&
          !["completed", "cancelled", "expired"].includes(order.fulfillmentStatus)
        );
    const normalized = orderSearch.trim().toLocaleLowerCase();
    return normalized
      ? queue.filter((order) => `${displayOrderNumber(order)} ${order.publicOrderNumber || ""} ${order.id} ${order.orderType || ""} ${order.customer || ""}`.toLocaleLowerCase().includes(normalized))
      : queue;
  }, [orders, filter, orderSearch]);

  const isNewTicket = selectedId === NEW_TICKET;
  const selectedPreview = useMemo(() => {
    const gross = isNewTicket
      ? cart.reduce((sum, item) => sum + Number(item.price || 0) * item.quantity, 0)
      : selectedOrder ? selectedItemsTotal : 0;
    const tendered = Number(cashInput || 0);
    return previewTotals(gross, discountType, discountId, tendered);
  }, [selectedOrder, selectedItemsTotal, isNewTicket, cart, discountType, discountId, cashInput]);

  const discountValid = discountType === "NONE"
    || (isValidDiscountId(discountId) && discountIdVerified);
  const amountDue = selectedPreview?.netAmountPayable ?? 0;
  const cashEnough = selectedPreview?.cashEnough ?? false;
  const canConfirm = !!selectedOrder && !isCancelledOrder && selectedOrder.paymentStatus === "pending" && discountValid
    && !hasLocalOrderEdits && (paymentMethod !== "Cash" || cashEnough);
  const canOpenTerminal = !!selectedOrder && !isCancelledOrder && selectedOrder.paymentStatus === "pending"
    && discountValid && !hasLocalOrderEdits;
  const selectedReceipt = selectedOrder ? receipts[String(selectedOrder.id)] : null;
  const walletUrl = demoAttempt?.method === "E-Wallet" ? demoAttempt.qrUrl || "" : "";
  const cardAttemptReady = demoAttempt?.orderId === selectedOrder?.id
    && demoAttempt?.method === "Card"
    && demoAttempt?.state === "PENDING";
  const cartTotal = cart.reduce((sum, item) => sum + Number(item.price || 0) * item.quantity, 0);
  const selectedTicketCount = isNewTicket
    ? cart.reduce((sum, item) => sum + item.quantity, 0)
    : selectedOrder?.paymentStatus === "pending"
      ? selectedItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
      : 0;

  function startNewTicket() {
    setCart([]);
    setOrderType("dine-in");
    setSelectedId(NEW_TICKET);
    setMobileView("menu");
    setDiscountType("NONE");
    setDiscountId("");
    setDiscountIdVerified(false);
    setCashInput("");
    setPaymentResult(null);
    if (demoAttempt?.state === "PENDING") cancelDemoAttempt();
    setShowCardPayment(false);
  }

  function addToCart(product) {
    if (isCancelledOrder) return;
    if (!product?.inStock) return;
    if (selectedOrder?.paymentStatus === "pending" && selectedId !== NEW_TICKET) {
      const currentItems = selectedOrderDraft?.items || selectedOrder.items || [];
      const currentItem = currentItems.find((item) => String(item.id) === String(product.id));
      const originalItem = selectedOrder.items?.find((item) => String(item.id) === String(product.id));
      const available = Math.min(99, (Number(product.qtyAvailable) || 0) + Number(originalItem?.quantity || 0));
      if (currentItem && currentItem.quantity >= available) {
        show(`Only ${product.qtyAvailable} ${product.name} available.`, "danger");
        return;
      }

      setOrderDrafts((current) => {
        const key = String(selectedOrder.id);
        const items = (current[key]?.items || selectedOrder.items || []).map((item) => ({ ...item }));
        const existing = items.find((item) => String(item.id) === String(product.id));
        if (existing) {
          existing.quantity += 1;
        } else {
          items.push({ ...product, quantity: 1 });
        }
        return { ...current, [key]: { items } };
      });
      return;
    }

    const currentItem = cart.find((item) => item.id === product.id);
    if (currentItem && currentItem.quantity >= Math.min(99, product.qtyAvailable)) {
      show(`Only ${product.qtyAvailable} ${product.name} available.`, "danger");
      return;
    }
    if (currentItem) {
      setCart((current) => current.map((item) => item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item));
    } else {
      setCart((current) => [...current, { ...product, quantity: 1 }]);
    }
  }

  function changeCartQuantity(productId, delta) {
    setCart((current) => current
      .map((item) => item.id === productId ? { ...item, quantity: item.quantity + delta } : item)
      .filter((item) => item.quantity > 0));
  }

  function changeOrderDraftQuantity(productId, delta) {
    if (!selectedOrder || !isEditableOrder) return;
    const key = String(selectedOrder.id);
    const currentItems = selectedOrderDraft?.items || selectedOrder.items || [];
    const targetItem = currentItems.find((item) => String(item.id) === String(productId));
    if (delta < 0 && currentItems.length === 1 && Number(targetItem?.quantity) <= 1) return;
    if (delta > 0) {
      const item = currentItems.find((entry) => String(entry.id) === String(productId));
      const product = menu.find((entry) => String(entry.id) === String(productId));
      const original = selectedOrder.items?.find((entry) => String(entry.id) === String(productId));
      const maximum = product
        ? Math.min(99, (Number(product.qtyAvailable) || 0) + Number(original?.quantity || 0))
        : 99;
      if (item && Number(item.quantity) >= maximum) {
        show(`Only ${Math.max(0, maximum - Number(original?.quantity || 0))} additional ${item.name} available.`, "danger");
        return;
      }
    }
    setOrderDrafts((current) => {
      const items = (current[key]?.items || selectedOrder.items || [])
        .map((item) => String(item.id) === String(productId)
          ? { ...item, quantity: Number(item.quantity) + delta }
          : item)
        .filter((item) => item.quantity > 0);
      return { ...current, [key]: { items } };
    });
  }

  function removeOrderDraftItem(productId) {
    if (!selectedOrder || !isEditableOrder) return;
    const key = String(selectedOrder.id);
    const currentItems = selectedOrderDraft?.items || selectedOrder.items || [];
    if (currentItems.length === 1) return;
    setOrderDrafts((current) => {
      const items = (current[key]?.items || selectedOrder.items || [])
        .filter((item) => String(item.id) !== String(productId));
      return { ...current, [key]: { items } };
    });
  }

  function discardOrderChanges() {
    if (!selectedOrder) return;
    const key = String(selectedOrder.id);
    setOrderDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  async function saveOrderChanges() {
    if (!selectedOrder || !selectedOrderDraft || !hasLocalOrderEdits || savingOrderChanges) return;
    if (!selectedOrderDraft.items.length) {
      show("An order must contain at least one item.", "danger");
      return;
    }

    setSavingOrderChanges(true);
    try {
      const updated = await Orders.modify(selectedOrder.id, selectedOrderDraft.items);
      if (String(updated?.order_id ?? updated?.orderId) !== String(selectedOrder.id)) {
        throw new Error("ERPNext did not confirm the order update.");
      }
      discardOrderChanges();
      await refresh();
      show("Order changes saved.", "success");
    } catch (err) {
      show(err?.message || "The order changes could not be saved.", "danger");
    } finally {
      setSavingOrderChanges(false);
    }
  }

  async function createTicket() {
    if (creatingOrder || cart.length === 0) return;
    setCreatingOrder(true);
    try {
      const clientRef = globalThis.crypto?.randomUUID?.()
        || `cashier-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const result = await Orders.create(
        cart.map(({ id, quantity }) => ({ id, quantity })),
        orderType,
        clientRef
      );
      setCart([]);
      pendingSelectedId.current = String(result.orderId);
      await refreshOrdersRef.current();
      setSelectedId(String(result.orderId));
      setMobileView("details");
      show(`Order #${result.orderId} created`, "success");
    } catch (err) {
      show(err?.message || "Unable to create the order.", "danger");
    } finally {
      setCreatingOrder(false);
    }
  }

  const cashReceived = Number(cashInput || 0);
  const quickCashAmounts = [
    { label: `Exact ${money(amountDue)}`, amount: amountDue },
    ...[200, 500, 1000]
      .filter((amount) => toCents(amount) > toCents(amountDue))
      .map((amount) => ({ label: money(amount), amount }))
  ];

  useEffect(() => {
    const dialog = receiptRef.current;
    if (!dialog) return;
    if (receiptOpen && selectedReceipt && !dialog.open) dialog.showModal();
    if (!receiptOpen && dialog.open) dialog.close();
  }, [receiptOpen, selectedReceipt]);

  useEffect(() => {
    const dialog = voidDialogRef.current;
    if (!dialog) return;
    if (voidDialogOpen && !dialog.open) dialog.showModal();
    if (!voidDialogOpen && dialog.open) dialog.close();
  }, [voidDialogOpen]);

  useEffect(() => {
    if (voidDialogOpen && !voidSubmitting && !canVoidOrder) {
      setVoidDialogOpen(false);
      setVoidReason("");
      setVoidConfirmed(false);
    }
  }, [voidDialogOpen, voidSubmitting, canVoidOrder]);

  useEffect(() => {
    const dialog = refundDialogRef.current;
    if (!dialog) return;
    if (refundDialogOpen && !dialog.open) dialog.showModal();
    if (!refundDialogOpen && dialog.open) dialog.close();
  }, [refundDialogOpen]);

  useEffect(() => {
    setCashInput("");
    setPaymentResult(null);
    paymentAttempt.current = null;
  }, [selectedId]);

  useEffect(() => {
    if (
      !demoAttempt
      || demoAttempt.method !== "E-Wallet"
      || demoAttempt.state !== "PENDING"
      || !showCardPayment
    ) return undefined;

    let active = true;
    let polling = false;
    async function pollAttempt() {
      if (polling) return;
      polling = true;
      try {
        const latest = await Orders.getPaymentAttempt(demoAttempt.orderId, demoAttempt.attemptId);
        if (!active) return;
        setDemoAttempt((current) => current?.attemptId === demoAttempt.attemptId
          ? { ...current, ...latest }
          : current);
        setDemoAttemptError("");
        if (latest.state === "SUCCEEDED") {
          const receipt = demoReceiptResult({ ...demoAttempt, ...latest });
          setPaymentResult(receipt);
          setReceipts((current) => ({ ...current, [String(demoAttempt.orderId)]: receipt }));
          show("Simulated E-Wallet payment recorded", "success");
          await refreshOrdersRef.current();
        } else if (latest.state === "FAILED") {
          show("Simulated E-Wallet payment failed. The order remains unpaid.", "danger");
        }
      } catch (pollError) {
        if (active) setDemoAttemptError(getErrorMessage(pollError, "Unable to check the simulated payment status."));
      } finally {
        polling = false;
      }
    }

    pollAttempt();
    const timer = window.setInterval(pollAttempt, 1800);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [demoAttempt?.attemptId, demoAttempt?.orderId, demoAttempt?.method, demoAttempt?.state, showCardPayment, show]);

  useEffect(() => {
    if (!selectedOrder) return;
    if (selectedOrder.paymentStatus !== "pending" && !showCardPayment) {
      setPaymentMethod("Card");
      setCashInput("");
      setDiscountType("NONE");
      setDiscountId("");
      setDiscountIdVerified(false);
    }
  }, [selectedOrder, showCardPayment]);

  useEffect(() => {
    if (paymentMethod !== "Cash" || selectedOrder?.paymentStatus !== "pending") return undefined;

    function handleCashKeyDown(event) {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;

      if (/^\d$/.test(event.key) || event.key === "." || event.key === "Backspace") {
        event.preventDefault();
        setCashInput((current) => editCashInput(current, event.key));
      } else if (event.key === "Escape") {
        event.preventDefault();
        setCashInput("");
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (canConfirm && !submitting) handlePayment();
      }
    }

    window.addEventListener("keydown", handleCashKeyDown);
    return () => window.removeEventListener("keydown", handleCashKeyDown);
  }, [paymentMethod, selectedOrder?.paymentStatus, cashInput, canConfirm, submitting]);

  async function handlePayment(force = false) {
    if (!selectedOrder || ["cancelled", "expired"].includes(selectedOrder.fulfillmentStatus) || (!force && !canConfirm)) return false;
    setSubmitting(true);
    try {
      const submittedMethod = paymentMethod;
      const payload = {
        payment_type: submittedMethod,
        discountType,
        discountId: discountId.trim(),
        discountIdVerified,
        cash_tendered: submittedMethod === "Cash" ? cashReceived : 0,
        change_due: submittedMethod === "Cash" ? selectedPreview.change : 0,
        cash_received_confirmed: submittedMethod === "Cash"
      };
      const fingerprint = JSON.stringify([selectedOrder.id, payload]);
      if (paymentAttempt.current?.fingerprint !== fingerprint) {
        const idempotencyKey = globalThis.crypto?.randomUUID?.()
          || `pay-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        paymentAttempt.current = { fingerprint, idempotencyKey };
      }
      payload.idempotency_key = paymentAttempt.current.idempotencyKey;
      const result = await Orders.pay(selectedOrder.id, payload);
      const returnedPaymentStatus = String(result?.payment_status ?? result?.paymentStatus ?? "").toUpperCase();
      if (returnedPaymentStatus && !["PAID", "ADVANCE_CONFIRMED", "SIMULATED"].includes(returnedPaymentStatus)) {
        paymentAttempt.current = null;
        await refresh();
        throw new Error(result?.message || `Payment was not completed (${returnedPaymentStatus.toLowerCase()}).`);
      }
      paymentAttempt.current = null;
      const receiptResult = {
        ...result,
        discount_id_number: discountType === "NONE" ? "" : discountId.trim()
      };
      setReceipts((current) => ({ ...current, [String(selectedOrder.id)]: receiptResult }));
      setPaymentResult(receiptResult);
      if (submittedMethod === "Cash") setShowCardPayment(true);
      setSuccess(true);
      show("Payment recorded", "success");
      await refresh();
      setTimeout(() => {
        setSubmitting(false);
        setSuccess(false);
        setCashInput("");
        setDiscountType("NONE");
        setDiscountId("");
        setDiscountIdVerified(false);
      }, 850);
      return true;
    } catch (err) {
      setSubmitting(false);
      setSuccess(false);
      if (err?.status === 409 && /expired/i.test(err.message || "")) {
        paymentAttempt.current = null;
        await refresh();
      }
      show(err?.message || "Payment failed.", "danger");
      return false;
    }
  }

  async function openReceipt(orderId) {
    setReceiptError("");
    const key = String(orderId);
    const order = orders.find((item) => String(item.id) === key);
    let result = receipts[key] || receiptFromOrder(order);
    if (result && !receipts[key]) {
      setReceipts((current) => ({ ...current, [key]: result }));
    }
    if (!result) {
      setReceiptLoading(true);
      let request = receiptRequests.current.get(key);
      if (!request) {
        request = Orders.receipt(orderId);
        receiptRequests.current.set(key, request);
      }
      try {
        result = await request;
        if (
          !result?.invoiceNumber ||
          !Array.isArray(result.items) ||
          !result.totals ||
          !Array.isArray(result.tenders)
        ) {
          throw new Error("The committed receipt is incomplete.");
        }
        setReceipts((current) => ({ ...current, [key]: result }));
      } catch (err) {
        setReceiptError(err?.message || "Unable to load the committed receipt.");
        return;
      } finally {
        if (receiptRequests.current.get(key) === request) receiptRequests.current.delete(key);
        setReceiptLoading(false);
      }
    }
    if (String(selectedId) !== key) return;
    setReceiptOpen(true);
    setReceiptTilt({ x: 0, y: 0 });
  }

  async function runOrderAction() {
    if (!action || !selectedOrder) return;
    try {
      if (action.type === "complete") await Orders.setFulfillment(selectedOrder.id, "completed");
      show(action.success, "success");
      setAction(null);
      await refresh();
    } catch (err) {
      show(err?.message || "The order could not be updated.", "danger");
    }
  }

  function openVoidDialog() {
    if (!canVoidOrder) return;
    setVoidReason("");
    setVoidConfirmed(false);
    voidAttempt.current = null;
    setVoidDialogOpen(true);
  }

  async function submitVoidOrder() {
    if (!selectedOrder || !canVoidOrder || voidSubmitting) return;
    const reason = voidReason.trim();
    if (!reason || reason.length > 500 || !voidConfirmed) return;

    const fingerprint = JSON.stringify([selectedOrder.id, reason]);
    if (voidAttempt.current?.fingerprint !== fingerprint) {
      voidAttempt.current = {
        fingerprint,
        idempotencyKey: createIdempotencyKey("void")
      };
    }

    setVoidSubmitting(true);
    try {
      const result = await Orders.void(selectedOrder.id, {
        reason,
        idempotencyKey: voidAttempt.current.idempotencyKey
      });
      if (
        result?.orderId !== String(selectedOrder.id) ||
        result.status !== "Voided" ||
        !Number.isFinite(Date.parse(result.updatedAt))
      ) {
        throw new Error("ERPNext did not confirm cancellation of the order.");
      }
      voidAttempt.current = null;
      setVoidDialogOpen(false);
      setVoidConfirmed(false);
      setVoidReason("");
      show("Unpaid order cancelled.", "success");
      await refresh();
    } catch (err) {
      show(err?.message || "The unpaid order could not be cancelled.", "danger");
      await refresh();
    } finally {
      setVoidSubmitting(false);
    }
  }

  async function submitFullRefund() {
    if (
      !selectedOrder ||
      selectedOrder.paymentStatus !== "paid" ||
      selectedOrder.fulfillmentStatus !== "completed" ||
      refundSubmitting
    ) return;
    const reason = refundReason.trim();
    if (!reason || reason.length > 500 || !refundConfirmed) return;

    const fingerprint = JSON.stringify([selectedOrder.id, reason]);
    if (refundAttempt.current?.fingerprint !== fingerprint) {
      const idempotencyKey = globalThis.crypto?.randomUUID?.()
        || `refund-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      refundAttempt.current = { fingerprint, idempotencyKey };
    }

    setRefundSubmitting(true);
    try {
      const result = await Orders.refund(selectedOrder.id, {
        reason,
        idempotencyKey: refundAttempt.current.idempotencyKey,
        confirmFullRefund: true
      });
      if (result?.payment_status !== "REFUNDED" || !result?.refund?.credit_note) {
        throw new Error("ERPNext did not confirm the full refund.");
      }
      refundAttempt.current = null;
      setRefundDialogOpen(false);
      setRefundConfirmed(false);
      show(
        result.refund.simulated
          ? "Full refund recorded as simulated; no provider was contacted."
          : "Full refund recorded.",
        "success"
      );
      await refresh();
    } catch (err) {
      show(err?.message || "The full refund could not be completed.", "danger");
      await refresh();
    } finally {
      setRefundSubmitting(false);
    }
  }

  function openFullRefundDialog() {
    if (!selectedOrder || selectedOrder.paymentStatus !== "paid" || selectedOrder.fulfillmentStatus !== "completed") return;
    setRefundConfirmed(false);
    setRefundDialogOpen(true);
  }

  function updateDiscount(nextType) {
    setDiscountType(nextType);
    setDiscountIdVerified(false);
    if (nextType === "NONE") setDiscountId("");
  }

  async function cancelDemoAttempt() {
    const current = demoAttempt;
    if (!current) return true;
    if (demoAttemptRequest.current) return false;
    demoAttemptRequest.current = true;
    setDemoAttemptLoading(true);
    setDemoAttemptError("");
    try {
      if (current.state === "PENDING") {
        await Orders.cancelPaymentAttempt(current.orderId, current.attemptId);
      }
      setDemoAttempt(null);
      return true;
    } catch (error) {
      const message = getErrorMessage(error, "Unable to cancel the simulated payment attempt.");
      setDemoAttemptError(message);
      show(message, "danger");
      return false;
    } finally {
      demoAttemptRequest.current = false;
      setDemoAttemptLoading(false);
    }
  }

  async function selectPaymentMethod(method) {
    if (!discountValid) {
      show("Enter a valid Senior Citizen or PWD ID before starting payment.", "danger");
      return false;
    }
    setPaymentMethod(method);
    setCashInput("");
    setPaymentResult(null);
    setDemoAttemptError("");

    const current = demoAttempt;
    const reuseCurrent = (
      current?.orderId === selectedOrder?.id
      && current.method === method
      && current.state === "PENDING"
      && current.discountType === discountType
      && current.discountIdNumber === (discountType === "NONE" ? "" : discountId.trim())
      && current.discountIdVerified === (discountType !== "NONE" && discountIdVerified)
    );
    if (reuseCurrent && (method !== "E-Wallet" || current.qrUrl)) return;
    if (method === "Cash" && !current) return;
    if (method !== "Cash" && !selectedOrder) {
      show("Select an order before starting a simulated payment.", "danger");
      return;
    }
    if (demoAttemptRequest.current) return;

    demoAttemptRequest.current = true;
    setDemoAttemptLoading(true);
    let createdAttempt = null;
    let cancelledPreviousAttempt = false;
    try {
      if (reuseCurrent) {
        const qr = await Orders.getPaymentAttemptQr(current.orderId, current.attemptId);
        const refreshedAttempt = {
          ...current,
          qrUrl: getWalletDemoUrl(current, qr.qrPayload),
          expiresAt: qr.expiresAt
        };
        setDemoAttempt(refreshedAttempt);
        return;
      }
      if (current?.state === "PENDING") {
        await Orders.cancelPaymentAttempt(current.orderId, current.attemptId);
        cancelledPreviousAttempt = true;
      }
      setDemoAttempt(null);
      if (method === "Cash") return;

      createdAttempt = await Orders.startPaymentAttempt(
        selectedOrder.id,
        method,
        createIdempotencyKey("demo-payment"),
        discountType,
        discountId.trim(),
        discountIdVerified
      );
      const nextAttempt = {
        ...createdAttempt,
        orderId: selectedOrder.id,
        method,
        discountType,
        discountIdNumber: discountType === "NONE" ? "" : discountId.trim(),
        discountIdVerified: discountType !== "NONE" && discountIdVerified
      };
      if (method === "E-Wallet") {
        const qr = await Orders.getPaymentAttemptQr(selectedOrder.id, createdAttempt.attemptId);
        nextAttempt.qrUrl = getWalletDemoUrl(createdAttempt, qr.qrPayload);
        nextAttempt.expiresAt = qr.expiresAt;
      }
      setDemoAttempt(nextAttempt);
    } catch (error) {
      const message = getErrorMessage(error, "Unable to start the simulated payment.");
      setDemoAttempt(createdAttempt
        ? { ...createdAttempt, orderId: selectedOrder.id, method }
        : current?.state === "PENDING" && !cancelledPreviousAttempt
          ? current
          : null);
      setDemoAttemptError(message);
      show(message, "danger");
    } finally {
      demoAttemptRequest.current = false;
      setDemoAttemptLoading(false);
    }
  }

  async function handleDemoCardPayment() {
    if (
      !selectedOrder
      || demoAttempt?.method !== "Card"
      || demoAttempt.state !== "PENDING"
    ) {
      show("The simulated Card attempt is not ready.", "danger");
      return false;
    }

    setSubmitting(true);
    try {
      const result = await Orders.simulateCardPaymentAttempt(selectedOrder.id, demoAttempt.attemptId);
      setDemoAttempt((current) => current?.attemptId === demoAttempt.attemptId
        ? { ...current, ...result }
        : current);
      if (result.state !== "SUCCEEDED") {
        show("Simulated Card payment failed. The order remains unpaid.", "danger");
        return false;
      }
      const receipt = demoReceiptResult({ ...demoAttempt, ...result });
      setPaymentResult(receipt);
      setReceipts((current) => ({ ...current, [String(selectedOrder.id)]: receipt }));
      show("Simulated Card payment recorded", "success");
      await refresh();
      return true;
    } catch (error) {
      show(getErrorMessage(error, "The simulated Card payment failed."), "danger");
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  async function signOut() {
    if (demoAttempt?.state === "PENDING" && !(await cancelDemoAttempt())) return;
    await Auth.logout();
    setUser(null);
    setSelectedId(null);
    setMobileView("list");
    setDiscountType("NONE");
    setDiscountId("");
    setDiscountIdVerified(false);
    setCashInput("");
    setPaymentResult(null);
    setShowCardPayment(false);
    setCart([]);
  }

  if (!user) {
    return <StaffLoginModal title="Cashier sign in" allowedRoles={ALLOWED_ROLES} onAuthorized={setUser} />;
  }

  return (
    <div className="cashier-app">
      <StaffHeader title="Cashier POS" tagline="Payment desk" user={user} onSignOut={signOut} />

      <div className={`cashier-layout ${mobileView === "details" ? "showing-details" : ""} ${mobileView === "menu" ? "showing-menu" : ""}`}>
        {selectedOrder && showCardPayment && (
          <CardPaymentTerminal
            isOpen={showCardPayment}
            amount={
              paymentMethod !== "Cash" && demoAttempt?.orderId === selectedOrder.id
                ? demoAttempt.amount
                : amountDue
            }
            vatAmount={selectedPreview.vat}
            discountAmount={selectedPreview.discount}
            discountType={discountType}
            cashierName={user.name}
            onReceiptPaperWidth={setReceiptPaperWidth}
            order={selectedOrder}
            disabled={submitting || demoAttemptLoading || isCancelledOrder}
            paymentMethod={paymentMethod}
            paymentResult={paymentResult}
            walletUrl={walletUrl}
            demoAttemptState={demoAttempt?.state}
            walletLoading={demoAttemptLoading}
            walletError={demoAttemptError}
            cardAttemptReady={cardAttemptReady}
            onSelectPaymentMethod={selectPaymentMethod}
            onCancelPaymentAttempt={cancelDemoAttempt}
            cashInput={cashInput}
            cashReceived={cashReceived}
            cashEnough={cashEnough}
            cashChange={selectedPreview.change}
            cashRemaining={Math.max(0, amountDue - cashReceived)}
            quickCashAmounts={quickCashAmounts}
            onCashKey={(key) => setCashInput((current) => editCashInput(current, key))}
            onCashAmount={(amount) => setCashInput(cashInputFromAmount(amount))}
            onCashClear={() => setCashInput("")}
            onClose={async () => {
              if (submitting || demoAttemptLoading) return;
              if (demoAttempt?.state === "PENDING" && !(await cancelDemoAttempt())) return;
              setShowCardPayment(false);
              setPaymentResult(null);
            }}
            onApproved={async () => {
              return paymentMethod === "Card"
                ? handleDemoCardPayment()
                : paymentMethod === "Cash"
                  ? handlePayment(true)
                  : false;
            }}
          />
        )}
        <aside className="order-list-panel">
          <div className="panel-head order-queue-head">
            <div className="order-queue-title">
              <div className="order-queue-head-left">
                <h2>Order Queue</h2>
                <span className="order-queue-count">{visibleOrders.length}</span>
              </div>
              <span className="order-queue-subtitle">
                {filter === "all" ? "Orders" : filter === "ready" ? "Ready to hand over" : "Active"}
              </span>
            </div>
            <SegmentedToggle
              label="Order filters"
              value={filter}
              onChange={setFilter}
              options={FILTERS}
            />
            <label className="order-search">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">Search orders</span>
              <input value={orderSearch} onChange={(event) => setOrderSearch(event.target.value)} placeholder="Search ticket or order type..." />
            </label>
            <button type="button" className="new-order-button" onClick={startNewTicket}>
              <Plus size={17} aria-hidden="true" /> New order
            </button>
          </div>

          <div className="order-list">
            {error && <p className="status-message error cashier-list-error" role="alert">{error}</p>}
            {loading ? (
              <div className="skeleton-stack">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div className="skeleton-card" key={idx} />
                ))}
              </div>
            ) : visibleOrders.length ? (
              visibleOrders.map((order) => (
                <button
                  key={order.id}
                  type="button"
                  className={`order-card ${String(order.id) === String(selectedId) ? "is-active" : ""}`}
                  style={{ "--card-accent": orderAccent(order) }}
                  onClick={() => { setSelectedId(String(order.id)); setMobileView("details"); }}
                >
                  <div className="order-card-top">
                    <span className="order-card-id">{displayOrderNumber(order)}</span>
                    <MoneyFlow
                      className="order-card-total"
                      value={orderDrafts[String(order.id)]
                        && !sameOrderItems(order.items || [], orderDrafts[String(order.id)].items)
                        ? orderDrafts[String(order.id)].items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0), 0)
                        : order.total}
                    />
                  </div>
                  <div className="row order-card-meta">
                    <span>{formatOrderLabel(order.orderType)}</span>
                    <span className="muted">{clockTime(order.createdAt)}</span>
                  </div>
                  <div className="badge-row">
                    <span className={badgeClass(PAYMENT_BADGE_CLASS, order.paymentStatus)}>{PAYMENT_LABELS[order.paymentStatus] || order.paymentStatus}</span>
                    <span className={badgeClass(FULFILLMENT_BADGE_CLASS, order.fulfillmentStatus)}>{FULFILLMENT_LABELS[order.fulfillmentStatus] || order.fulfillmentStatus}</span>
                  </div>
                </button>
              ))
            ) : (
              <div className="cashier-empty-state">No orders in this queue.</div>
            )}
          </div>
        </aside>

        <ProductCatalog
          categories={categories}
          menu={menu}
          loading={menuLoading}
          error={menuError}
          onRetry={() => loadMenu(true)}
          cartCount={selectedTicketCount}
          disabled={isCancelledOrder}
          onAdd={addToCart}
          onContinue={() => setMobileView("details")}
        />

        <main className="order-details-panel">
          {isNewTicket ? (
            <div className="details-card new-ticket-card ticket-details-card">
              <button type="button" className="mobile-back-btn" onClick={() => setMobileView("menu")}>
                <ArrowLeft size={16} aria-hidden="true" /> Menu
              </button>
              <div className="details-header">
                <div>
                  <div className="cashier-eyebrow">New ticket</div>
                  <h2>Current Order</h2>
                </div>
                <span className="badge badge-pending">Not submitted</span>
              </div>
              <div className="ticket-customer-row">
                <div><span className="cashier-eyebrow">Customer</span><strong>Walk-in Customer</strong></div>
                <SegmentedToggle
                  label="Order type"
                  value={orderType}
                  onChange={setOrderType}
                  options={[
                    { value: "dine-in", label: "Dine In" },
                    { value: "take-out", label: "Take Out" }
                  ]}
                />
              </div>
              <div className="cart-items" aria-live="polite">
                {cart.length ? cart.map((item) => (
                  <div className="cart-item" key={item.id}>
                    <div className="cart-item-copy">
                      <strong>{item.name}</strong>
                      <span><MoneyFlow value={item.price} /> each</span>
                    </div>
                    <div className="cart-quantity">
                      <button type="button" onClick={() => changeCartQuantity(item.id, -1)} aria-label={`Remove one ${item.name}`}><span aria-hidden="true">−</span></button>
                      <output aria-label={`${item.quantity} ${item.name}`}>{item.quantity}</output>
                      <button type="button" onClick={() => changeCartQuantity(item.id, 1)} disabled={item.quantity >= Math.min(99, item.qtyAvailable)} aria-label={`Add one ${item.name}`}><Plus size={14} aria-hidden="true" /></button>
                    </div>
                    <strong className="cart-item-total"><MoneyFlow value={item.price * item.quantity} /></strong>
                  </div>
                )) : (
                  <div className="cart-empty">
                    <ShoppingBag size={25} aria-hidden="true" />
                    <p>Your ticket is empty.</p>
                    <button type="button" onClick={() => setMobileView("menu")}>Browse menu</button>
                  </div>
                )}
              </div>
              <div className="cart-summary">
                <div><span>Subtotal (VAT inclusive)</span><strong><MoneyFlow value={cartTotal} /></strong></div>
                <div><span>VAT preview</span><strong><MoneyFlow value={previewTotals(cartTotal).vat} /></strong></div>
                <div className="net-line"><span>Total payable</span><strong><MoneyFlow value={cartTotal} /></strong></div>
                <p>Server pricing and availability are authoritative when the order is submitted.</p>
                <button type="button" className="primary-button" disabled={!cart.length || creatingOrder || menuLoading} onClick={createTicket}>
                  {creatingOrder ? <><RefreshCw className="spin" size={16} /> Creating order…</> : <><ShoppingBag size={17} /> Create order · <MoneyFlow value={cartTotal} /></>}
                </button>
              </div>
            </div>
          ) : !selectedOrder ? (
            <div className="cashier-empty-state large">Select an order to begin payment.</div>
          ) : (
            <>
            <button type="button" className="mobile-back-btn" onClick={() => setMobileView("list")}>
              <ArrowLeft size={16} aria-hidden="true" /> Orders
            </button>
            <div className="details-card ticket-details-card">
              <div className="details-header">
                <div>
                  <div className="cashier-eyebrow">Order</div>
                  <h2>{displayOrderNumber(selectedOrder)}</h2>
                  <div className="ticket-order-meta">
                    <span>{selectedOrder.customer || "Walk-in Customer"}</span>
                    <span>{formatOrderLabel(selectedOrder.orderType)}</span>
                  </div>
                </div>
                <div className="badge-row">
                  <span className={badgeClass(PAYMENT_BADGE_CLASS, selectedOrder.paymentStatus)}>{PAYMENT_LABELS[selectedOrder.paymentStatus]}</span>
                  <span className={badgeClass(FULFILLMENT_BADGE_CLASS, selectedOrder.fulfillmentStatus)}>{FULFILLMENT_LABELS[selectedOrder.fulfillmentStatus]}</span>
                </div>
              </div>

              <div className="order-items">
                {selectedItems.map((item) => (
                  <div key={`${selectedOrder.id}-${item.id}`} className={`item-row ticket-item-row ${selectedOrder.paymentStatus === "pending" ? "is-editable" : ""}`}>
                    {isEditableOrder ? (
                      <div className="ticket-line-controls">
                        <button
                          type="button"
                          aria-label={`Remove one ${item.name}`}
                          title="An order must contain at least one item."
                          disabled={selectedItems.length === 1 && Number(item.quantity) <= 1}
                          onClick={() => changeOrderDraftQuantity(item.id, -1)}
                        ><Minus size={13} aria-hidden="true" /></button>
                        <output aria-label={`${item.quantity} ${item.name}`}>{item.quantity}</output>
                        <button
                          type="button"
                          aria-label={`Add one ${item.name}`}
                          onClick={() => changeOrderDraftQuantity(item.id, 1)}
                        ><Plus size={13} aria-hidden="true" /></button>
                      </div>
                    ) : (
                      <span className="ticket-line-quantity">{item.quantity}×</span>
                    )}
                    <span className="ticket-line-name">{item.name}</span>
                    <MoneyFlow className="ticket-line-total" value={item.price * item.quantity} />
                    {isEditableOrder && (
                      <button
                        type="button"
                        className="ticket-line-remove"
                        aria-label={`Remove ${item.name}`}
                        title="An order must contain at least one item."
                        disabled={selectedItems.length === 1}
                        onClick={() => removeOrderDraftItem(item.id)}
                      ><Trash2 size={15} aria-hidden="true" /></button>
                    )}
                  </div>
                ))}
                {!selectedItems.length && <p className="ticket-empty-note">No items. Add products from the menu.</p>}
              </div>
              {hasLocalOrderEdits && (
                <div className="order-draft-actions" aria-label="Order changes">
                  <button
                    type="button"
                    className="btn btn--outline"
                    onClick={discardOrderChanges}
                    disabled={savingOrderChanges}
                  >
                    Discard changes
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={saveOrderChanges}
                    disabled={savingOrderChanges || !selectedOrderDraft?.items.length}
                  >
                    {savingOrderChanges ? "Saving changes…" : "Save order changes"}
                  </button>
                </div>
              )}
              <div className="totals-row">
                <span>Total</span>
                <strong><MoneyFlow value={hasLocalOrderEdits ? selectedItemsTotal : selectedOrder.total} /></strong>
              </div>

              {!isCancelledOrder && (isEditableOrder || success) ? (
                <>
                  <section className="payment-section">
                    <div className="section-label">Discount</div>
                    <SegmentedToggle
                      label="Discount selection"
                      value={discountType}
                      onChange={updateDiscount}
                      compact
                      options={[
                        { value: "NONE", label: "None" },
                        { value: "SENIOR", label: "Senior Citizen" },
                        { value: "PWD", label: "PWD" }
                      ]}
                    />

                    {discountType !== "NONE" && (
                      <p className="draft-payment-warning" role="status">
                        Cashier must inspect the original ID and confirm below. ERPNext recalculates the VAT-exempt base and discount.
                      </p>
                    )}
                    {discountType !== "NONE" && (
                      <div className="discount-input-wrap">
                        <label className="field-label" htmlFor="discount-id">
                          {discountType === "SENIOR" ? "Senior Citizen ID" : "PWD ID"}
                        </label>
                        <input
                          id="discount-id"
                          className="text-input"
                          value={discountId}
                          onChange={(event) => {
                            setDiscountId(event.target.value);
                            setDiscountIdVerified(false);
                          }}
                          placeholder={discountType === "SENIOR" ? "Senior Citizen ID" : "PWD ID"}
                          aria-invalid={!discountValid}
                        />
                        <label className="discount-id-verification">
                          <input
                            type="checkbox"
                            checked={discountIdVerified}
                            onChange={(event) => setDiscountIdVerified(event.target.checked)}
                            disabled={!isValidDiscountId(discountId)}
                          />
                          I inspected and verified the original ID
                        </label>
                      </div>
                    )}
                  </section>

                  <section className="payment-section ticket-total-section">
                    <div className="section-label">Payment summary</div>
                    <div className="payment-breakdown">
                      <div><span>Gross total</span><strong><MoneyFlow value={selectedPreview.gross} /></strong></div>
                      <div><span>VAT amount</span><strong>{money(selectedPreview.vat)}</strong></div>
                      <div><span>VAT exempt base</span><strong>{money(selectedPreview.vatExempt)}</strong></div>
                      <div><span>{discountType === "NONE" ? "Discount" : `${discountType} discount`}</span><strong>{money(selectedPreview.discount)}</strong></div>
                      <div className="net-line"><span>Net payable</span><strong><MoneyFlow value={amountDue} /></strong></div>
                    </div>
                  </section>
                  <div className="payment-actions">
                    <button
                      type="button"
                      className={`primary-button charge-button ${submitting ? "is-loading" : ""} ${success ? "is-success" : ""}`}
                      onClick={() => setShowCardPayment(true)}
                      disabled={submitting || !canOpenTerminal}
                    >
                      {success ? (
                        <>
                          <Check size={16} />
                          Payment recorded
                        </>
                      ) : submitting ? (
                        <>
                          <RefreshCw className="spin" size={16} />
                          "Opening payment terminal"
                        </>
                      ) : (
                        <>
                          <CreditCard size={16} />
                          Charge {money(amountDue)}
                        </>
                      )}
                    </button>
                  </div>
                  {canVoidOrder && (
                    <div className="order-actions">
                      <button type="button" className="btn btn--danger" onClick={openVoidDialog}>
                        Cancel order
                      </button>
                    </div>
                  )}
                </>
              ) : isCancelledOrder ? (
                <div className="payment-state-panel payment-state-panel--cancelled">
                  <strong>Order cancelled</strong>
                  <span>This order can no longer be edited or charged.</span>
                </div>
              ) : (
                <div className="payment-state-panel">
                  <div className="success-icon"><Check size={24} /></div>
                  <strong>{PAYMENT_LABELS[selectedOrder.paymentStatus]}</strong>
                  <span>
                    {selectedOrder.paymentStatus === "refunded"
                      ? "Full refund recorded; inventory was not restocked."
                      : selectedOrder.paymentStatus === "advance_confirmed"
                        ? "A verified ERPNext advance is recorded."
                      : selectedOrder.paymentMethod ? `Paid by ${selectedOrder.paymentMethod}` : "Payment received"}
                  </span>
                  <button type="button" className="receipt-button" onClick={() => openReceipt(selectedOrder.id)} disabled={receiptLoading}>
                    {receiptLoading ? <RefreshCw className="spin" size={16} /> : <ReceiptText size={16} />}
                    {receiptLoading ? "Loading receipt" : "View receipt"}
                  </button>
                  {receiptError && <p className="status-message error">{receiptError}</p>}
                  <div className="order-actions">
                    {selectedOrder.paymentStatus === "paid" && selectedOrder.fulfillmentStatus === "ready" && (
                      <button type="button" className="btn btn--primary" onClick={() => setAction({ type: "complete", title: "Complete hand-over?", message: "This removes the order from the customer status board.", confirmLabel: "Hand over", success: "Order handed over" })}>
                        Hand over: complete
                      </button>
                    )}
                    {selectedOrder.paymentStatus === "paid" && selectedOrder.fulfillmentStatus === "completed" && (
                      <button type="button" className="btn btn--outline" onClick={openFullRefundDialog}>
                        Refund full amount
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
            </>
          )}
        </main>
      </div>

      <ConfirmDialog open={!!action} {...(action || {})} onCancel={() => setAction(null)} onConfirm={runOrderAction} />
      <dialog
        ref={voidDialogRef}
        className="confirm-dialog refund-dialog"
        aria-labelledby="void-dialog-title"
        onCancel={(event) => { event.preventDefault(); setVoidDialogOpen(false); }}
      >
        <h2 id="void-dialog-title">Cancel unpaid order?</h2>
        <p className="muted">
          This permanently voids the Sales Order. It must still be unpaid and awaiting payment; ERPNext rechecks eligibility.
        </p>
        <label className="field-label" htmlFor="void-reason">Reason (required)</label>
        <textarea
          id="void-reason"
          className="text-input"
          value={voidReason}
          maxLength={500}
          onChange={(event) => setVoidReason(event.target.value)}
          rows={3}
        />
        <label className="refund-confirmation">
          <input
            type="checkbox"
            checked={voidConfirmed}
            onChange={(event) => setVoidConfirmed(event.target.checked)}
          />
          I confirm this unpaid order should be cancelled.
        </label>
        <div className="row confirm-dialog__actions">
          <button
            type="button"
            className="btn btn--outline"
            onClick={() => setVoidDialogOpen(false)}
            disabled={voidSubmitting}
          >
            Keep order
          </button>
          <button
            type="button"
            className="btn btn--danger"
            onClick={submitVoidOrder}
            disabled={voidSubmitting || !voidReason.trim() || !voidConfirmed}
          >
            {voidSubmitting ? "Cancelling…" : "Cancel unpaid order"}
          </button>
        </div>
      </dialog>
      <dialog
        ref={refundDialogRef}
        className="confirm-dialog refund-dialog"
        aria-labelledby="refund-dialog-title"
        onCancel={(event) => { event.preventDefault(); setRefundDialogOpen(false); }}
      >
        <h2 id="refund-dialog-title">Confirm full refund</h2>
        <p className="muted">
          This creates a full ERPNext credit note and refund entry. Partial refunds are not supported.
          Cash must be physically returned. Card and E-Wallet refunds are simulated; no provider is contacted.
          Inventory will not be restocked.
        </p>
        <label className="field-label" htmlFor="refund-reason">Reason (required)</label>
        <textarea
          id="refund-reason"
          className="text-input"
          value={refundReason}
          maxLength={500}
          onChange={(event) => setRefundReason(event.target.value)}
          rows={3}
        />
        <label className="refund-confirmation">
          <input
            type="checkbox"
            checked={refundConfirmed}
            onChange={(event) => setRefundConfirmed(event.target.checked)}
          />
          I confirm a full refund for this completed order.
        </label>
        <div className="row confirm-dialog__actions">
          <button
            type="button"
            className="btn btn--outline"
            onClick={() => setRefundDialogOpen(false)}
            disabled={refundSubmitting}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={submitFullRefund}
            disabled={refundSubmitting || !refundReason.trim() || !refundConfirmed}
          >
            {refundSubmitting ? "Processing…" : `Refund ${money(selectedOrder?.total)}`}
          </button>
        </div>
      </dialog>
      {selectedReceipt && (
        <dialog
          ref={receiptRef}
          className="receipt-dialog"
          style={{ "--receipt-paper-width": receiptPaperWidth ? `${receiptPaperWidth}px` : undefined }}
          onCancel={(event) => { event.preventDefault(); setReceiptOpen(false); }}
        >
            <article
              className="receipt-paper receipt-paper--inspectable"
              style={{ transform: `perspective(900px) rotateX(${receiptTilt.x}deg) rotateY(${receiptTilt.y}deg)` }}
              onPointerDown={(event) => { event.preventDefault(); receiptDrag.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }}
              onPointerMove={(event) => { if (!receiptDrag.current) return; event.preventDefault(); setReceiptTilt({ x: Math.max(-8, Math.min(8, (event.clientY - receiptDrag.current.y) * -0.12)), y: Math.max(-12, Math.min(12, (event.clientX - receiptDrag.current.x) * 0.12)) }); }}
              onPointerUp={() => { receiptDrag.current = null; setReceiptTilt({ x: 0, y: 0 }); }}
              onPointerCancel={() => { receiptDrag.current = null; setReceiptTilt({ x: 0, y: 0 }); }}
            >
              <p className="receipt-inspection-hint">Drag to inspect</p>
              <ReceiptContent
                result={selectedReceipt}
                order={selectedOrder}
                cashierName={user.name}
                titleId="receipt-title"
              />
            </article>
            <div className="receipt-actions">
              <button type="button" className="receipt-button" onClick={() => window.print()}><Printer size={16} /> Print</button>
              <button type="button" className="receipt-close" onClick={() => setReceiptOpen(false)} aria-label="Close receipt">×</button>
            </div>
        </dialog>
      )}
    </div>
  );
}
