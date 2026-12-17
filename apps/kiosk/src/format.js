export const peso = (n) => "₱" + (Number.isFinite(Number(n)) ? Number(n).toFixed(2) : "0.00");

export const currency = (n) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2
  }).format(Number(n) || 0);
