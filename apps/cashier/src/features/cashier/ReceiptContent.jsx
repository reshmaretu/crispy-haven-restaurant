function money(value, currency = "PHP") {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(value || 0));
}

export default function ReceiptContent({ result, order, cashierName, titleId }) {
  const currency = result?.currency || order?.currency || "PHP";
  const formatMoney = (value) => money(value, currency);
  const receipt = result?.receipt || {};
  const header = receipt.header || {};
  const breakdown = receipt.breakdown || {};
  const contractReceipt = Array.isArray(result?.items) && result?.totals;
  const items = contractReceipt
    ? result.items.map((item) => ({
        item_name: item.itemName,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        subtotal: item.lineTotal
      }))
    : receipt.items || order?.items || [];
  const tender = Array.isArray(result?.tenders) ? result.tenders[0] : null;
  const paymentMethod = result?.payment_type
    || result?.paymentType
    || tender?.method
    || breakdown.payment_type
    || order?.paymentMethod
    || "Card";
  const gross = result?.grossTotal ?? result?.gross_total ?? breakdown.gross_total ?? result?.totals?.subtotal ?? order?.total ?? 0;
  const vat = result?.vatAmount ?? result?.vat_amount ?? breakdown.vat_amount ?? result?.totals?.tax ?? 0;
  const vatExempt = result?.vatExemptAmount ?? result?.vat_exempt_sales ?? breakdown.vat_exempt_sales ?? 0;
  const discount = result?.discountAmount ?? result?.senior_pwd_discount ?? breakdown.senior_pwd_discount ?? 0;
  const discountType = result?.discountType ?? result?.discount_type ?? breakdown.discount_type ?? "NONE";
  const discountIdNumber = result?.discountIdNumber ?? result?.discount_id_number ?? breakdown.discount_id_number ?? "";
  const discountIdVerified = result?.discountIdVerified ?? result?.discount_id_verified ?? breakdown.discount_id_verified ?? false;
  const amountDue = result?.netAmountPayable
    ?? result?.net_amount_payable
    ?? breakdown.net_amount_payable
    ?? result?.totals?.total
    ?? order?.total
    ?? 0;
  const change = result?.change ?? result?.change_due ?? result?.changeDue ?? breakdown.change_due ?? 0;
  const cashReceived = result?.cashTendered
    ?? result?.cash_tendered
    ?? tender?.cashTendered
    ?? breakdown.tendered_cash
    ?? (tender?.method === "Cash" ? Number(tender.amount || 0) + Number(change || 0) : 0);
  const date = result?.issuedAt || header.date_time || order?.paidAt || order?.createdAt;
  const simulationLabel = result?.simulationLabel || result?.simulation_label;
  const invoiceNumber = result?.invoiceNumber || receipt.receipt_number;
  const publicOrderNumber = result?.publicOrderNumber || header.order_number || order?.displayOrderNumber || order?.id;

  return (
    <>
      <h2 id={titleId}>{receipt.restaurant_name || "Crispy Haven"}</h2>
      <p>{header.branch || "Main Branch"}</p>
      <div className="receipt-meta">
        <span>Receipt {invoiceNumber || `R-${order?.id}`}</span>
        <span>Order #{publicOrderNumber}</span>
      </div>
      <p className="receipt-cashier">Date: {date ? new Date(date).toLocaleString() : "—"}</p>
      <p className="receipt-cashier">
        Cashier: {header.cashier_name || cashierName || "Cashier"} · {paymentMethod}
      </p>
      <div className="receipt-lines">
        {items.map((item, index) => {
          const quantity = Number(item.quantity || 0);
          const unitPrice = Number(item.unit_price ?? item.price ?? 0);
          return (
            <div className="receipt-line" key={`${item.id || item.item_name || item.name}-${index}`}>
              <span>
                {quantity} × {item.item_name || item.name}
                <small>{formatMoney(unitPrice)} each</small>
              </span>
              <strong>{formatMoney(item.subtotal ?? unitPrice * quantity)}</strong>
            </div>
          );
        })}
      </div>
      <div className="receipt-breakdown">
        {contractReceipt ? (
          <>
            <div><span>Gross total</span><strong>{formatMoney(gross)}</strong></div>
            <div><span>VAT amount</span><strong>{formatMoney(vat)}</strong></div>
            <div><span>VAT exempt base</span><strong>{formatMoney(vatExempt)}</strong></div>
            <div>
              <span>{discountType !== "NONE" ? `${discountType} discount` : "Discount"}</span>
              <strong>{formatMoney(discount)}</strong>
            </div>
            {discountIdNumber && (
              <>
                <div><span>Discount ID</span><strong>{discountIdNumber}</strong></div>
                <div><span>ID inspection</span><strong>{discountIdVerified ? "Verified" : "Not verified"}</strong></div>
              </>
            )}
            <div className="net-line"><span>Amount due</span><strong>{formatMoney(amountDue)}</strong></div>
          </>
        ) : (
          <>
            <div><span>Gross total</span><strong>{formatMoney(gross)}</strong></div>
            <div><span>VAT amount</span><strong>{formatMoney(vat)}</strong></div>
            <div><span>VAT exempt base</span><strong>{formatMoney(vatExempt)}</strong></div>
            <div>
              <span>{discountType !== "NONE" ? `${discountType} discount` : "Discount"}</span>
              <strong>{formatMoney(discount)}</strong>
            </div>
            {discountIdNumber && <div><span>Discount ID</span><strong>{discountIdNumber}</strong></div>}
            <div className="net-line"><span>Amount due</span><strong>{formatMoney(amountDue)}</strong></div>
          </>
        )}
        <div><span>Payment</span><strong>{paymentMethod}</strong></div>
        {contractReceipt && tender && <div><span>Amount paid</span><strong>{formatMoney(tender.amount)}</strong></div>}
        {paymentMethod === "Cash" && !contractReceipt && <>
          <div><span>Cash received</span><strong>{formatMoney(cashReceived)}</strong></div>
          <div><span>Change</span><strong>{formatMoney(change)}</strong></div>
        </>}
        {paymentMethod === "Cash" && contractReceipt && result.change !== undefined && (
          <>
            <div><span>Cash received</span><strong>{formatMoney(cashReceived)}</strong></div>
            <div><span>Change</span><strong>{formatMoney(change)}</strong></div>
          </>
        )}
      </div>
      {simulationLabel && <p className="receipt-footer">{simulationLabel}</p>}
      <p className="receipt-footer">
        {simulationLabel ? "Demo outcome recorded; no provider settlement." : "Payment committed · Thank you"}
      </p>
    </>
  );
}
