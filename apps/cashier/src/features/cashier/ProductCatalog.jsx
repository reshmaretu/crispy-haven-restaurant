import { useMemo, useState } from "react";
import { Plus, Search, ShoppingBag } from "lucide-react";

function money(value) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(value || 0));
}

export default function ProductCatalog({
  categories,
  menu,
  loading,
  error,
  onRetry,
  cartCount,
  disabled = false,
  onAdd,
  onContinue
}) {
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => {
    const normalized = search.trim().toLocaleLowerCase();
    return menu.filter((item) =>
      (category === "all" || item.category === category)
      && (!normalized || `${item.name} ${item.desc || ""}`.toLocaleLowerCase().includes(normalized))
    );
  }, [menu, category, search]);

  return (
    <section className="product-catalog-panel" aria-label="Product catalog">
      <header className="catalog-header">
        <div className="catalog-heading">
          <h2>Products</h2>
          <span className="catalog-subtitle">MENU</span>
        </div>
        <label className="catalog-search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Search menu</span>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search menu..." />
        </label>
        <div className="catalog-categories" aria-label="Menu categories">
          <button type="button" className={category === "all" ? "is-active" : ""} onClick={() => setCategory("all")}>All items</button>
          {categories.map((item) => (
            <button key={item.id} type="button" className={category === item.id ? "is-active" : ""} onClick={() => setCategory(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <div className="catalog-body">
        {error && menu.length > 0 && (
          <p className="catalog-refresh-warning" role="status">
            Menu refresh failed. Showing the last loaded menu: {error}
          </p>
        )}
        {loading && menu.length === 0 ? (
          <div className="catalog-loading" role="status">Loading menu…</div>
        ) : error && menu.length === 0 ? (
          <div className="catalog-message" role="alert">
            <p>{error}</p>
            <button type="button" className="catalog-retry" onClick={onRetry}>Retry menu</button>
          </div>
        ) : filtered.length ? (
          <div className="product-grid">
            {filtered.map((item) => (
              <article className={`product-card${item.inStock ? "" : " is-sold-out"}`} key={item.id}>
                <div className="product-image-wrap">
                  {item.image ? <img src={item.image} alt="" loading="lazy" /> : <div className="product-image-fallback" aria-hidden="true"><ShoppingBag /></div>}
                  <span className={`product-stock ${item.inStock ? "is-available" : "is-unavailable"}`}>
                    {item.inStock ? `${item.qtyAvailable} in stock` : "Sold out"}
                  </span>
                </div>
                <div className="product-copy">
                  <h3>{item.name}</h3>
                  {item.desc && <p>{item.desc}</p>}
                </div>
                <footer className="product-card-footer">
                  <strong>{money(item.price)}</strong>
                  <button type="button" onClick={() => onAdd(item)} disabled={!item.inStock || disabled} aria-label={`Add ${item.name} to ticket`}>
                    <Plus size={19} aria-hidden="true" />
                  </button>
                </footer>
              </article>
            ))}
          </div>
        ) : (
          <div className="catalog-message">No menu items match this search.</div>
        )}
      </div>

      <footer className="catalog-mobile-footer">
        <span>{cartCount} {cartCount === 1 ? "item" : "items"} in ticket</span>
        <button type="button" onClick={onContinue} disabled={!cartCount}>Review ticket</button>
      </footer>
    </section>
  );
}
