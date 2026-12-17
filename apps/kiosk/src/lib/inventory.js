export function availableQuantity(item) {
  if (!item || item.inStock !== true) return 0;
  if (item.qtyAvailable === null) return Number.MAX_SAFE_INTEGER;

  const quantity = Number(item.qtyAvailable);
  return Number.isFinite(quantity) && quantity > 0 ? Math.floor(quantity) : 0;
}
