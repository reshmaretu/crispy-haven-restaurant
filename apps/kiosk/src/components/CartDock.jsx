export default function CartDock({ itemCount, total, onViewCart }) {
  return (
    <div className="cart-dock" role="region" aria-label="Cart summary">
      <div className="cart-dock-container">
        <div className="cart-dock-left">
          <div className="cart-dock-icon" aria-hidden="true">
            🛒
          </div>
          <div className="cart-dock-label">
            <span className="cart-dock-items">
              {itemCount} {itemCount === 1 ? "item" : "items"} in tray
            </span>
            <span className="cart-dock-total">{total}</span>
          </div>
        </div>
        <button
          type="button"
          className="cart-dock-btn"
          disabled={itemCount === 0}
          onClick={onViewCart}
          aria-label={`Review order: ${itemCount} items, ${total}`}
        >
          Review Order
        </button>
      </div>
    </div>
  );
}
