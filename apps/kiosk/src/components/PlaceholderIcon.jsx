import { Drumstick, Utensils } from "lucide-react";

// Fallback rendered when a menu item has no image (item.image is empty).
// ERPNext is the source of truth for item.image; this keeps cards complete
// when an asset path is missing instead of showing a broken image.
export const PlaceholderIcon = ({ category = "all", size = 40 }) => {
  const ICONS = {
    all: Utensils,
    burgers: Drumstick,
    chicken: Drumstick,
    rice: Utensils,
    pasta: Utensils,
    snacks: Utensils,
    drinks: Utensils,
    desserts: Utensils
  };
  const Icon = ICONS[category] || Utensils;
  return (
    <div
      className="product-image-placeholder"
      style={{ fontSize: size }}
      aria-hidden="true"
    >
      <Icon size={size * 0.55} />
    </div>
  );
};
