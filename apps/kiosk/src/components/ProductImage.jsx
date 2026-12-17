import { useEffect, useState } from "react";
import { CategoryIcon } from "./CategoryIcon.jsx";
import { imageSources } from "../lib/images.js";

/**
 * Product image with a single, reusable fallback chain:
 *
 *   ERPNext image URL (item.image) -> local /item-images/<id>.<ext> -> category placeholder
 *
 * The ERPNext image is tried first when the live menu supplies one. If it is
 * absent or fails to load, the corresponding local image is tried. If both
 * sources fail, this component renders the category placeholder itself (so the
 * caller never needs a fallback expression).
 *
 * `localAttempted` tracks whether the local asset has already been tried:
 *   - When an ERPNext image URL exists, we start on the ERPNext image and the
 *     local fallback is unattempted (`localAttempted = false`).
 *   - When there is no ERPNext image, we start on the local asset, so it is
 *     already "attempted" from the first render (`localAttempted = true`).
 *
 * Image errors are handled once: a failed ERPNext image retries the local
 * image exactly once, and a failed local image stops permanently. There is no
 * infinite retry loop and no repeated state updates.
 *
 * All hooks are called unconditionally (in the same order on every render), so
 * there are no hook-order errors.
 */
export function ProductImage({ item, size = 40 }) {
  const { erpnext, local } = imageSources(item);
  const [src, setSrc] = useState(erpnext || local || null);
  const [localAttempted, setLocalAttempted] = useState(!erpnext);
  const [failed, setFailed] = useState(false);

  // A polling update can replace the ERPNext URL for the same item. Reset the
  // one-shot state so a newly supplied URL gets its first, highest-priority try.
  useEffect(() => {
    setSrc(erpnext || local || null);
    setLocalAttempted(!erpnext);
    setFailed(false);
  }, [erpnext, local]);

  // Both sources failed (or none exist): render the category placeholder so
  // there is never a broken-image icon or an empty image container.
  if (failed || !src) {
    return <CategoryIcon id={item?.category || "all"} size={size} aria-hidden="true" />;
  }

  const onError = () => {
    if (failed) return;
    // Started on the ERPNext image and haven't tried local yet: fall back once.
    if (!localAttempted && local && local !== erpnext) {
      setLocalAttempted(true);
      setSrc(local);
      return;
    }
    // Local image (or the only available source) failed: stop, show placeholder.
    setFailed(true);
    setSrc(null);
  };

  return (
    <img
      src={src}
      alt={item ? item.name : ""}
      className="product-img"
      loading="lazy"
      width={size}
      height={size}
      onError={onError}
      decoding="async"
    />
  );
}
