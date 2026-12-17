import { CupSoda, Drumstick, IceCreamCone, Pizza, Sandwich, Soup, Utensils, UtensilsCrossed, Wheat } from "lucide-react";

// The adapter still sends emoji for categories; the UI ignores them and maps the category id to a Lucide icon.
// When `thumbnail` is set, the icon is wrapped in a rounded placeholder thumbnail container so it can later be
// swapped for a real category image from ERPNext without changing the layout.
const ICONS = {
  all: Utensils, burgers: Sandwich, chicken: Drumstick, rice: Wheat,
  pasta: Pizza, snacks: Soup, drinks: CupSoda, desserts: IceCreamCone
};
export const CategoryIcon = ({ id, size = 20, thumbnail = false }) => {
  const Icon = ICONS[id] || UtensilsCrossed;
  const icon = <Icon size={size} aria-hidden="true" />;
  if (!thumbnail) return icon;
  return (
    <span className="category-thumbnail" style={{ width: size, height: size, minWidth: size }}>
      {icon}
    </span>
  );
};
