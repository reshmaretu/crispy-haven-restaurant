import { motion } from "motion/react";
import { animated, useSpring } from "@react-spring/web";
import { useDrag } from "@use-gesture/react";
import { QRCodeSVG } from "qrcode.react";
import { Banknote, BatteryFull, Check, CreditCard, Printer, Square, Wallet, Wifi } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import MoneyFlow from "./MoneyFlow.jsx";
import ReceiptContent from "./ReceiptContent.jsx";
import { useMagstripeSwipe } from "./useMagstripeSwipe";

const PHASE_LABELS = {
  choosingPayment: "Choose payment method",
  cashEntry: "Enter cash received",
  waitingForCard: "Tap / insert / swipe card",
  waitingForWallet: "Scan to simulate wallet payment",
  draggingCard: "Move card to the reader",
  cardDetected: "Swipe across the reader",
  processing: "Processing...",
  approved: "Payment approved",
  terminalRepositioning: "Printing receipt",
  printing: "Printing receipt",
  receiptReady: "Receipt ready",
  complete: "Payment complete"
};

function money(value) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(value || 0));
}

function rectanglesOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function overlapArea(a, b) {
  const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return width * height;
}

export default function CardPaymentTerminal({
  amount,
  vatAmount = 0,
  discountAmount = 0,
  discountType = "NONE",
  cashierName,
  onReceiptPaperWidth,
  order,
  disabled,
  onApproved,
  onClose,
  isOpen,
  onSelectPaymentMethod,
  onCancelPaymentAttempt,
  cashInput,
  cashReceived,
  cashEnough,
  cashChange,
  cashRemaining,
  quickCashAmounts,
  onCashKey,
  onCashAmount,
  onCashClear,
  paymentMethod = "Card",
  paymentResult,
  walletUrl,
  demoAttemptState,
  walletLoading = false,
  walletError = "",
  cardAttemptReady = true
}) {
  const [stage, setStage] = useState("choosingPayment");
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState(new Date());
  const [screenPoweredOn, setScreenPoweredOn] = useState(false);
  const [screenPoweringOff, setScreenPoweringOff] = useState(false);
  const animationRef = useRef(null);
  const [{ terminalX, terminalY }, terminalSpring] = useSpring(() => ({
    terminalX: 0,
    terminalY: 0,
    config: { mass: 0.9, tension: 280, friction: 30 }
  }));
  const [{ terminalSlideX, terminalSlideY }, terminalSlideSpring] = useSpring(() => ({
    terminalSlideX: 0,
    terminalSlideY: window.innerHeight,
    config: { mass: 0.9, tension: 300, friction: 34 }
  }));
  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(tick);
  }, []);
  const [cardVisible, setCardVisible] = useState(true);
  const [isClosing, setIsClosing] = useState(false);
  const [walletCancelDialogOpen, setWalletCancelDialogOpen] = useState(false);
  const [walletCancelClosesTerminal, setWalletCancelClosesTerminal] = useState(false);
  const [walletCancelSubmitting, setWalletCancelSubmitting] = useState(false);
  const [walletCancelError, setWalletCancelError] = useState("");
  const [readerLip, setReaderLip] = useState(null);
  const [cardOrigin, setCardOrigin] = useState({ left: 0, top: 0 });
  const [receiptOrigin, setReceiptOrigin] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const cardRef = useRef(null);
  const readerRef = useRef(null);
  const printerMouthRef = useRef(null);
  const receiptPaperRef = useRef(null);
  const displayRef = useRef(null);
  const stageRef = useRef(null);
  const terminalDragRef = useRef(null);
  const receiptDragOriginRef = useRef({ x: 0, y: 0, rotateX: 0, rotateY: 0 });
  const timersRef = useRef([]);
  const onApprovedRef = useRef(onApproved);
  const [{ receiptX, receiptY, receiptRotateX, receiptRotateY }, receiptSpring] = useSpring(() => ({
    receiptX: 0,
    receiptY: 0,
    receiptRotateX: 0,
    receiptRotateY: 0,
    config: { mass: 0.85, tension: 220, friction: 28 }
  }));
  const bindReceipt = useDrag(({ first, last, movement: [movementX, movementY] }) => {
    if (stage !== "receiptReady") return;
    if (first) {
      receiptDragOriginRef.current = {
        x: receiptX.get(),
        y: receiptY.get(),
        rotateX: receiptRotateX.get(),
        rotateY: receiptRotateY.get()
      };
    }

    const origin = receiptDragOriginRef.current;
    const next = {
      x: origin.x + movementX,
      y: origin.y + movementY,
      rotateX: origin.rotateX - movementY * 0.8,
      rotateY: origin.rotateY + movementX * 0.8
    };
    receiptSpring.start({
      receiptX: next.x,
      receiptY: next.y,
      receiptRotateX: next.rotateX,
      receiptRotateY: next.rotateY,
      immediate: true
    });

    if (last) receiptDragOriginRef.current = next;
  }, {
    filterTaps: true,
    pointer: { touch: true }
  });
  const bindTerminal = useDrag(({ active, offset: [x, y], first, last }) => {
    const display = displayRef.current;
    const card = cardRef.current;
    if (!display) return;

    if (first) {
      terminalDragRef.current = {
        startX: x,
        startY: y,
        displayRect: display.getBoundingClientRect(),
        cardRect: card?.getBoundingClientRect() ?? null,
        lastSafeX: x,
        lastSafeY: y
      };
    }

    const drag = terminalDragRef.current;
    if (!drag) return;

    let nextX = x;
    let nextY = y;
    if (drag.cardRect) {
      const currentRect = {
        left: drag.displayRect.left + drag.lastSafeX - drag.startX,
        right: drag.displayRect.right + drag.lastSafeX - drag.startX,
        top: drag.displayRect.top + drag.lastSafeY - drag.startY,
        bottom: drag.displayRect.bottom + drag.lastSafeY - drag.startY
      };
      const nextRect = {
        left: drag.displayRect.left + x - drag.startX,
        right: drag.displayRect.right + x - drag.startX,
        top: drag.displayRect.top + y - drag.startY,
        bottom: drag.displayRect.bottom + y - drag.startY
      };
      const currentOverlap = overlapArea(currentRect, drag.cardRect);
      const nextOverlap = overlapArea(nextRect, drag.cardRect);
      if (nextOverlap > currentOverlap + 2) {
        nextX = drag.lastSafeX;
        nextY = drag.lastSafeY;
      } else {
        drag.lastSafeX = x;
        drag.lastSafeY = y;
      }
    } else {
      drag.lastSafeX = x;
      drag.lastSafeY = y;
    }

    terminalSpring.start({
      terminalX: nextX,
      terminalY: nextY,
      immediate: active,
      config: active
        ? { mass: 0.7, tension: 480, friction: 34 }
        : { mass: 0.9, tension: 280, friction: 30 }
    });
    if (last) terminalDragRef.current = null;
  }, {
    from: () => [terminalX.get(), terminalY.get()],
    filterTaps: true,
    pointer: { touch: true }
  });
  const reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  onApprovedRef.current = onApproved;
  const magstripe = useMagstripeSwipe({
    enabled: !disabled
      && paymentMethod === "Card"
      && cardAttemptReady
      && cardVisible
      && stage === "waitingForCard",
    cardRef,
    slotRef: readerRef,
    trackRef: readerRef,
    onDragStart: () => setDragging(true),
    onDragEnd: () => {
      setDragging(false);
      setStage("waitingForCard");
    },
    onSwipeComplete: () => {
      setDragging(false);
      setStage("processing");
    }
  });

  function clearTimers() {
    timersRef.current.forEach((timer) => window.clearTimeout(timer));
    timersRef.current = [];
  }

  function closeTerminal() {
    // Smoothly power off the screen (white → black) so the darkening is
    // visible and gradual instead of instant, before the terminal leaves.
    setScreenPoweredOn(false);
    setScreenPoweringOff(true);

    // Once the screen has darkened, slide the terminal down to the bottom
    // of the screen and fade the overlay out.
    const exitTimer = window.setTimeout(() => {
      setIsClosing(true);
    }, reducedMotion ? 400 : 1200);

    // Remove the overlay after the exit animation finishes.
    const closeTimer = window.setTimeout(() => onClose?.(), reducedMotion ? 800 : 1800);
    timersRef.current.push(exitTimer, closeTimer);
  }

  function requestWalletCancellation(closeTerminalAfterCancel = false) {
    if (disabled || isClosing) return;
    setWalletCancelError("");
    setWalletCancelClosesTerminal(closeTerminalAfterCancel);
    setWalletCancelDialogOpen(true);
  }

  async function requestClose() {
    if (disabled || isClosing) return;
    if (paymentMethod === "E-Wallet" && demoAttemptState === "PENDING") {
      requestWalletCancellation(true);
      return;
    }
    if (paymentMethod === "Card" && demoAttemptState === "PENDING") {
      const cancelled = await onCancelPaymentAttempt?.();
      if (cancelled !== true) return;
    }
    closeTerminal();
  }

  async function confirmWalletCancellation() {
    if (disabled || walletCancelSubmitting) return;
    setWalletCancelError("");
    setWalletCancelSubmitting(true);
    try {
      const cancelled = await onCancelPaymentAttempt?.();
      if (cancelled !== true) {
        setWalletCancelError(walletError || "The payment attempt was not cancelled. You can retry or keep it open.");
        return;
      }

      setWalletCancelDialogOpen(false);
      if (walletCancelClosesTerminal) {
        closeTerminal();
      } else {
        setStage("choosingPayment");
        setCardVisible(true);
      }
    } catch (error) {
      setWalletCancelError(error instanceof Error ? error.message : "Unable to cancel the simulated payment attempt.");
    } finally {
      setWalletCancelSubmitting(false);
    }
  }

  function resetState() {
    clearTimers();
    setStage("choosingPayment");
    terminalSpring.start({ terminalX: 0, terminalY: 0, immediate: true });
    terminalSlideSpring.start({ terminalSlideY: typeof window !== "undefined" ? window.innerHeight : 0, immediate: true });
    receiptSpring.start({
      receiptX: 0,
      receiptY: 0,
      receiptRotateX: 0,
      receiptRotateY: 0,
      immediate: true
    });
    terminalDragRef.current = null;
    setDragging(false);
    setCardVisible(true);
    setIsClosing(false);
    setWalletCancelDialogOpen(false);
    setWalletCancelClosesTerminal(false);
    setWalletCancelSubmitting(false);
    setWalletCancelError("");
    setScreenPoweringOff(false);
    setReceiptOrigin({ left: 0, top: 0, width: 0, height: 0 });
  }

  useEffect(() => {
    if (!isOpen) {
      resetState();
      setScreenPoweredOn(false);
      setScreenPoweringOff(false);
      return;
    }

    setStage("choosingPayment");

    // Slide up from bottom
    terminalSlideSpring.start({ terminalSlideY: 0 });

    // After slide completes, brighten screen (phone turning on)
    const timer = window.setTimeout(() => setScreenPoweredOn(true), reducedMotion ? 50 : 500);
    timersRef.current.push(timer);

    return () => clearTimers();
  }, [isOpen, reducedMotion]);

  async function choosePayment(method) {
    const accepted = await onSelectPaymentMethod(method);
    if (accepted === false) return;
    setCardVisible(true);
    setStage(method === "Cash" ? "cashEntry" : method === "E-Wallet" ? "waitingForWallet" : "waitingForCard");
  }

  async function backToMethods() {
    if (paymentMethod === "E-Wallet" && demoAttemptState === "PENDING") {
      requestWalletCancellation();
      return;
    }
    if (paymentMethod === "Card" && demoAttemptState === "PENDING") {
      const cancelled = await onCancelPaymentAttempt?.();
      if (cancelled === false) return;
    }
    if (paymentMethod === "Card" && stage !== "choosingPayment") {
      if (!cardVisible) return;
      setCardVisible(false);
      setStage("choosingPayment");
      magstripe.reset(undefined, true);
      return;
    }
    setStage("choosingPayment");
    setCardVisible(true);
  }

  useEffect(() => {
    if (stage === "processing") {
      const timer = window.setTimeout(() => {
        const finishProcessing = () => {
          setCardVisible(false);
          setStage("approved");
        };
        if (paymentMethod === "Card") {
          magstripe.reset(finishProcessing, true);
        } else {
          finishProcessing();
        }
      }, reducedMotion ? 250 : 1200);
      timersRef.current.push(timer);
      return () => window.clearTimeout(timer);
    }

    if (stage === "approved") {
      if (paymentMethod === "E-Wallet") return undefined;
      const timer = window.setTimeout(async () => {
        const accepted = await onApprovedRef.current?.();
        if (accepted) {
          setStage("terminalRepositioning");
        } else {
          setCardVisible(true);
          setStage(paymentMethod === "Cash" ? "cashEntry" : paymentMethod === "E-Wallet" ? "waitingForWallet" : "waitingForCard");
        }
      }, reducedMotion ? 150 : 850);
      timersRef.current.push(timer);
      return () => window.clearTimeout(timer);
    }

    if (stage === "terminalRepositioning") {
      const timer = window.setTimeout(() => setStage("printing"), reducedMotion ? 120 : 700);
      timersRef.current.push(timer);
      return () => window.clearTimeout(timer);
    }

    if (stage === "printing") {
      const timer = window.setTimeout(() => {
        receiptSpring.start({
          receiptX: terminalX.get(),
          receiptY: terminalY.get(),
          receiptRotateX: 0,
          receiptRotateY: 0,
          immediate: true
        });
        setStage("receiptReady");
      }, reducedMotion ? 120 : 3200);
      timersRef.current.push(timer);
      return () => window.clearTimeout(timer);
    }

    return undefined;
  }, [stage, reducedMotion, paymentMethod, magstripe.reset, receiptSpring, terminalX, terminalY]);

  useEffect(() => {
    if (
      paymentMethod === "E-Wallet"
      && stage === "waitingForWallet"
      && demoAttemptState === "SUCCEEDED"
    ) {
      setStage("terminalRepositioning");
    }
  }, [paymentMethod, stage, demoAttemptState]);

  useEffect(() => () => clearTimers(), []);

  useLayoutEffect(() => {
    if (stage !== "printing") return;
    const measureReceipt = () => {
      const mouth = printerMouthRef.current;
      const paper = receiptPaperRef.current;
      const stageElement = stageRef.current;
      if (!mouth || !paper || !stageElement) return;
      const mouthRect = mouth.getBoundingClientRect();
      const stageRect = stageElement.getBoundingClientRect();
      const width = Math.max(1, mouthRect.width);
      const height = paper.offsetHeight;
      setReceiptOrigin({
        left: mouthRect.left - stageRect.left - terminalX.get() + (mouthRect.width - width) / 2,
        top: mouthRect.top - stageRect.top - terminalY.get() + mouthRect.height / 2 - height,
        width,
        height
      });
      onReceiptPaperWidth?.(width);
      receiptSpring.start({
        receiptX: terminalX.get(),
        receiptY: terminalY.get(),
        receiptRotateX: 0,
        receiptRotateY: 0,
        immediate: true
      });
    };

    measureReceipt();
  }, [stage, paymentResult, order, terminalX, terminalY, receiptSpring, onReceiptPaperWidth]);

  useEffect(() => {
    if (stage !== "receiptReady" || !receiptOrigin.width || !stageRef.current) return;
    const stageRect = stageRef.current.getBoundingClientRect();
    const next = {
      receiptX: (stageRect.width - receiptOrigin.width) / 2 - receiptOrigin.left,
      receiptY: (stageRect.height - receiptOrigin.height) / 2 - receiptOrigin.top,
      receiptRotateX: 0,
      receiptRotateY: 0
    };
    receiptSpring.start({
      ...next,
      config: reducedMotion
        ? { duration: 80 }
        : { mass: 0.9, tension: 180, friction: 28 }
    });
    receiptDragOriginRef.current = {
      x: next.receiptX,
      y: next.receiptY,
      rotateX: 0,
      rotateY: 0
    };
  }, [stage, receiptOrigin, receiptSpring, reducedMotion]);

  useLayoutEffect(() => {
    if (!isOpen || paymentMethod !== "Card" || stage === "choosingPayment") return undefined;

    const measureLip = () => {
      const reader = readerRef.current;
      const stageElement = stageRef.current;
      if (!reader || !stageElement) return;
      const readerRect = reader.getBoundingClientRect();
      const terminal = stageElement.querySelector(".payment-terminal");
      if (!terminal) return;
      const terminalRect = terminal.getBoundingClientRect();
      const stageRect = stageElement.getBoundingClientRect();
      const card = cardRef.current;
      const cardWidth = card?.offsetWidth ?? 208;
      const cardHeight = card?.offsetHeight ?? 112;
      const width = readerRect.width;
      const terminalOffsetX = terminalX.get();
      const terminalOffsetY = terminalY.get();
      setReaderLip({
        left: readerRect.left - stageRect.left - terminalOffsetX + (readerRect.width - width) / 2,
        top: readerRect.top - stageRect.top - terminalOffsetY,
        width,
        height: readerRect.height + 8
      });
      setCardOrigin({
        left: Math.min(
          Math.max(8, terminalRect.right - stageRect.left + 26),
          Math.max(8, window.innerWidth - stageRect.left - cardWidth - 8)
        ),
        top: readerRect.top - stageRect.top + readerRect.height / 2 - cardHeight / 2
      });
    };

    const frame = window.requestAnimationFrame(measureLip);
    window.addEventListener("resize", measureLip);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", measureLip);
    };
  }, [isOpen, paymentMethod, stage, terminalX, terminalY]);

  const isReceiptVisible = stage === "printing" || stage === "receiptReady" || stage === "complete";
  const isTerminalBusy = ["processing", "approved", "terminalRepositioning", "printing", "receiptReady", "complete"].includes(stage);

  return (
    <div className={`payment-overlay ${isOpen ? "is-open" : ""} ${isClosing ? "is-closing" : ""}`} aria-live="polite">
      <div className="payment-overlay__backdrop" aria-hidden="true" onClick={requestClose} />
      <div ref={stageRef} className="payment-overlay__stage">
        <div className="payment-terminal-drag-layer">
          <animated.div className="terminal-slide-wrapper" style={{ x: 0, y: terminalSlideY }}>
            <div className={`payment-terminal ${isReceiptVisible ? "is-printing" : ""}`}>
          <div className="payment-terminal__body">
            <animated.div className="terminal-printer-housing" style={{ x: terminalX, y: terminalY }}>
              <div className="terminal-hardware-head"><img src="/Maya.svg" alt="Maya" /></div>

              <div className={`terminal-printer ${stage === "printing" ? "is-printing" : ""}`}>
                <div ref={printerMouthRef} className="terminal-printer-mouth"><span /></div>
              </div>
            </animated.div>

            <animated.div
              ref={readerRef}
              className="payment-terminal__reader"
              style={{ x: terminalX, y: terminalY, opacity: dragging ? 1 : 0 }}
              aria-label="Magnetic card reader groove"
            />

            <animated.div ref={displayRef} className="terminal-display-housing" style={{ x: terminalX, y: terminalY }}>
              <div className="terminal-lcd-card">
                <section className={`payment-terminal__screen ${screenPoweredOn ? "screen-power-on" : screenPoweringOff ? "screen-power-off" : ""}`} aria-label="Terminal display">
                  <div className="terminal-screen-content">
                    <div className="terminal-screen-header">
                      <span className="statusbar-clock">{now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                      <div className="statusbar-right">
                        <span className="statusbar-item statusbar-wifi"><Wifi size={13} /></span>
                        <span className="statusbar-item statusbar-battery"><BatteryFull size={13} /></span>
                      </div>
                    </div>
                    <div className="terminal-screen-body">
                <div className="terminal-order-summary">
                  <div><span>TICKET #{order?.id}</span><b className={`terminal-payment-badge terminal-payment-badge--${paymentResult?.simulated ? "simulated" : order?.paymentStatus || "pending"}`}>{paymentResult?.simulated ? "SIMULATED" : order?.paymentStatus === "paid" ? "PAID" : "AWAITING PAYMENT"}</b></div>
                  <strong className="terminal-order-amount"><MoneyFlow value={amount} /></strong>
                  <small>{order?.items?.length || 0} items · VAT {money(vatAmount)}</small>
                  <small className="terminal-order-discount">Discount ({discountType === "NONE" ? "none" : discountType}) · {money(discountAmount)}</small>
                </div>

                {stage === "choosingPayment" && (
                  <div className="terminal-method-picker">
                    <h2>Choose payment method</h2>
                    <p>Select how the customer will pay.</p>
                    <button type="button" onClick={() => choosePayment("Cash")} disabled={disabled}>
                      <span className="terminal-method-icon terminal-method-icon--cash"><Banknote size={19} /></span>
                      <span><strong>Cash Payment</strong><small>Numpad calculator & quick bill tender</small></span><i>›</i>
                    </button>
                    <button type="button" onClick={() => choosePayment("Card")} disabled={disabled}>
                      <span className="terminal-method-icon terminal-method-icon--card"><CreditCard size={19} /></span>
                      <span><strong>Card · SIMULATED</strong><small>Drag the demo card through the reader</small></span><i>›</i>
                    </button>
                    <button type="button" onClick={() => choosePayment("E-Wallet")} disabled={disabled}>
                      <span className="terminal-method-icon terminal-method-icon--wallet"><Wallet size={19} /></span>
                      <span><strong>E-Wallet · SIMULATED</strong><small>Scan the Cashier-hosted demo QR code</small></span><i>›</i>
                    </button>
                  </div>
                )}

                {stage === "waitingForCard" && !dragging && (
                  <div className="terminal-instruction">
                    <CreditCard size={25} aria-hidden="true" />
                    <strong>{cardAttemptReady ? "Swipe the demo card through the slot" : "Starting simulated Card attempt"}</strong>
                    <span>{cardAttemptReady
                      ? "Drag the demo card across the reader above."
                      : demoAttemptState === "FAILED"
                        ? "Simulated Card payment failed. The order remains unpaid. Go back to retry."
                        : walletError || "Please wait for the Cashier system."}</span>
                  </div>
                )}

                {stage === "waitingForWallet" && (
                  <div className="terminal-wallet">
                    <div className="terminal-wallet__brand">
                      <img src="/qrph.png" alt="QRPH visual branding only" />
                      <strong className="terminal-wallet__merchant">Crispy Haven</strong>
                    </div>
                    <strong className="terminal-wallet__demo-label">SIMULATED DEMO</strong>
                    <div className="terminal-wallet__qr-frame">
                      <div className="terminal-wallet__qr" data-qr-url={walletUrl || undefined}>
                        {walletLoading
                          ? <span>Preparing simulated QR…</span>
                          : walletUrl
                            ? <QRCodeSVG value={walletUrl} size={132} level="M" includeMargin aria-label="Cashier-hosted simulated payment QR code" />
                            : <span>{walletError || "QR unavailable"}</span>}
                      </div>
                    </div>
                    <strong className="terminal-wallet__amount"><MoneyFlow value={amount} /></strong>
                    <button
                      type="button"
                      className="terminal-wallet__cancel"
                      onClick={() => {
                        if (demoAttemptState === "PENDING") requestWalletCancellation();
                        else backToMethods();
                      }}
                      disabled={disabled || walletLoading || walletCancelSubmitting}
                    >
                      Cancel payment
                    </button>
                    <span className="terminal-wallet__disclaimer">
                      QRPH is visual branding only. This QR opens the Cashier-hosted demo; no provider payment is made.
                    </span>
                    <span className="terminal-wallet__status" role="status" aria-live="polite">
                      {demoAttemptState === "SUCCEEDED"
                        ? "Simulated payment confirmed."
                        : demoAttemptState === "FAILED"
                          ? "Simulated payment failed. The order remains unpaid."
                          : demoAttemptState === "EXPIRED"
                            ? "This attempt expired. Ask the Cashier to display a new QR."
                            : walletError || "Scan with the separate demo phone, then choose Simulate payment."}
                    </span>
                  </div>
                )}

                {stage === "cashEntry" && (
                  <div className="terminal-cash-entry">
                    <div className="terminal-cash-due"><span>Amount due</span><strong><MoneyFlow value={amount} /></strong></div>
                    <label className="terminal-cash-received"><span>Cash received</span><output><MoneyFlow value={cashReceived} /></output></label>
                    <p className={cashEnough ? "is-enough" : ""}>{cashEnough ? `Change ${money(cashChange)}` : `Remaining ${money(cashRemaining)}`}</p>
                    <div className="terminal-cash-keypad" role="group" aria-label="Cash amount keypad">
                      {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "Backspace"].map((key) => (
                        <button key={key} type="button" aria-label={key === "Backspace" ? "Delete last digit" : key === "." ? "Decimal point" : `Digit ${key}`} onClick={() => onCashKey(key)} disabled={disabled}>
                          {key === "Backspace" ? "⌫" : key}
                        </button>
                      ))}
                    </div>
                    <div className="terminal-cash-quick" aria-label="Quick cash amounts">
                      {quickCashAmounts.map(({ label, amount: quickAmount }, index) => (
                        <button key={`${label}-${index}`} type="button" onClick={() => onCashAmount(quickAmount)} disabled={disabled}>{label}</button>
                      ))}
                    </div>
                    <div className="terminal-cash-actions">
                      <button type="button" className="terminal-wallet__confirm" onClick={() => setStage("processing")} disabled={disabled || !cashEnough}>Charge {money(amount)}</button>
                      <button type="button" className="terminal-clear-button" onClick={onCashClear} disabled={disabled || !cashInput}>Clear amount</button>
                    </div>
                  </div>
                )}

                {["processing", "approved", "terminalRepositioning", "printing", "receiptReady", "complete"].includes(stage) && (
                  <div className={`terminal-progress terminal-progress--${stage}`}>
                    {stage === "processing" ? <span className="payment-terminal__spinner" aria-label="Processing" /> : stage === "approved" ? <Check size={30} /> : <Printer size={28} />}
                    <strong>{PHASE_LABELS[stage]}</strong>
                    <span>{stage === "processing" || stage === "approved" ? "Please wait while this demo payment completes." : "Your receipt is printing from the terminal above."}</span>
                  </div>
                )}
                    </div>
                  </div>
                {walletCancelDialogOpen && (
                  <div
                    className="terminal-wallet-cancel-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="terminal-wallet-cancel-title"
                  >
                    <strong id="terminal-wallet-cancel-title">Cancel simulated E-Wallet payment?</strong>
                    <p>The QR attempt will be cancelled. No provider payment is made.</p>
                    {walletCancelError && <p className="terminal-wallet-cancel-error" role="alert">{walletCancelError}</p>}
                    <div className="terminal-wallet-cancel-actions">
                      <button
                        type="button"
                        onClick={() => setWalletCancelDialogOpen(false)}
                        disabled={disabled || walletCancelSubmitting}
                      >
                        Keep payment
                      </button>
                      <button
                        type="button"
                        onClick={confirmWalletCancellation}
                        disabled={disabled || walletCancelSubmitting}
                      >
                            {walletCancelSubmitting ? "Cancelling..." : "Confirm cancellation"}
                      </button>
                    </div>
                  </div>
                )}
              <div className="terminal-screen-power-overlay" />
              <div className="terminal-navigation">
                <button
                  type="button"
                  className="terminal-previous"
                  onClick={backToMethods}
                  disabled={disabled || stage === "choosingPayment" || !cardVisible}
                  aria-label="Previous"
                >
                  <span aria-hidden="true" />
                </button>
                <button type="button" className="terminal-home-handle" {...bindTerminal()} aria-label="Drag terminal" title="Drag terminal">
                  <span aria-hidden="true" />
                </button>
                <button type="button" className="terminal-overview" onClick={requestClose} aria-label="Exit terminal" title="Exit">
                  <Square size={15} strokeWidth={1.8} />
                </button>
              </div>
                </section>
              </div>
            </animated.div>
            {cardVisible &&
            paymentMethod === "Card" &&
            cardAttemptReady &&
            stage === "waitingForCard" && (
              <animated.div
                ref={cardRef}
                className={`mock-payment-card ${dragging ? "is-dragging" : ""}`}
                {...magstripe.bind()}
                style={{ ...magstripe.style }}
              >
                <span className="mock-payment-card__chip" />
                <span className="mock-payment-card__number">••••  ••••  ••••  3456</span>
                <span className="mock-payment-card__holder">CRISPY HAVEN</span>
              </animated.div>
            )}
          </div>
        </div>
      </animated.div>
    </div>

        {readerLip && cardVisible && paymentMethod === "Card" && (
          <div className="terminal-card-faceplate" aria-hidden="true">
            <animated.span style={{ ...readerLip, x: terminalX, y: terminalY, zIndex: 1, opacity: dragging ? 1 : 0 }} />
          </div>
        )}

        {isReceiptVisible && (
          <animated.div
            className={`payment-receipt payment-receipt--${stage === "printing" ? "printing" : "ready"} ${isClosing ? "is-closing" : ""}`}
            style={{
              left: receiptOrigin.left,
              top: receiptOrigin.top,
              width: receiptOrigin.width || (printerMouthRef.current?.offsetWidth || 0),
              visibility: receiptOrigin.width > 0 ? "visible" : "hidden",
              x: stage === "printing" ? terminalX : receiptX,
              y: stage === "printing" ? terminalY : receiptY
            }}
          >
              <animated.article
                ref={receiptPaperRef}
                {...bindReceipt()}
                className={`receipt-paper ${stage === "receiptReady" ? "receipt-paper--inspectable" : "receipt-paper--printing"}`}
                style={{ rotateX: receiptRotateX, rotateY: receiptRotateY, transformPerspective: 1100 }}
              >
                <ReceiptContent result={paymentResult} order={order} cashierName={cashierName} />
              </animated.article>
          </animated.div>
        )}
      </div>
    </div>
  );
}
