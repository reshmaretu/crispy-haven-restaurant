import { CategoryIcon } from "./CategoryIcon.jsx";

/**
 * Base skeleton cell. Reuses the existing `.skeleton` token (index.css) — a
 * subtle pulse on the Crispy Haven surface palette. Animation is disabled for
 * `prefers-reduced-motion` and when the kiosk motion toggle is off
 * (`[data-motion="off"]`), so reduced-motion users see static skeletons.
 * Every skeleton piece is aria-hidden so screen readers do not announce each
 * box; a single aria-label/aria-busy on the loading region conveys status.
 */
export function Skeleton({ className = "", style }) {
  return (
    <div className={`skeleton ${className}`} style={style} aria-hidden="true" />
  );
}

/** Skeleton for one product card on the menu screen. Mirrors the product-card
 *  layout (image area, name, price, two description lines, add button). */
export function SkeletonMenuCard() {
  return (
    <div className="skeleton-menu-card">
      <div className="skeleton skeleton--image" />
      <div className="skeleton-menu-card__content">
        <Skeleton className="skeleton--name" style={{ width: "62%" }} />
        <Skeleton className="skeleton--price" style={{ width: "26%" }} />
        <Skeleton className="skeleton--desc" style={{ width: "100%" }} />
        <Skeleton className="skeleton--desc" style={{ width: "52%" }} />
      </div>
      <Skeleton className="skeleton--button" />
    </div>
  );
}

/** Skeleton for one review line item (thumbnail + name + price + stepper). */
export function SkeletonReviewItem() {
  return (
    <div className="skeleton-review-item">
      <div className="skeleton skeleton--thumb" />
      <div className="skeleton-review-item__content">
        <Skeleton className="skeleton--name" style={{ width: "55%" }} />
        <Skeleton className="skeleton--price" style={{ width: "30%" }} />
      </div>
      <div className="skeleton skeleton--stepper" />
    </div>
  );
}

/** Skeleton for the review ticket summary (subtotal / VAT / total rows). */
export function SkeletonReviewBill() {
  return (
    <div className="skeleton-review-bill">
      <Skeleton className="skeleton--row" style={{ width: "44%" }} />
      <Skeleton className="skeleton--row" style={{ width: "44%" }} />
      <Skeleton className="skeleton--row skeleton--row--total" style={{ width: "56%" }} />
    </div>
  );
}

/** Skeleton chip placeholder for one category button while the menu loads.
 *  Decorative and non-interactive; announces nothing to screen readers. */
export function SkeletonCategoryChip() {
  return (
    <div className="skeleton-category-chip" aria-hidden="true">
      <Skeleton className="skeleton--chip" />
    </div>
  );
}

/** Skeleton for the order confirmation ticket content. */
export function SkeletonConfirm() {
  return (
    <div className="skeleton-confirm">
      <Skeleton className="skeleton--ticket-id" />
      <Skeleton className="skeleton--meta" style={{ width: "40%" }} />
      <Skeleton className="skeleton--summary" style={{ width: "44%" }} />
      <Skeleton className="skeleton--steps" style={{ width: "100%" }} />
    </div>
  );
}
