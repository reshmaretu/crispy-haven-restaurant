// Local product image mapping for the standalone kiosk.
//
// Maps each menu item id (ERPNext item_code) to its root-relative image URL
// under public/item-images/. Entries are limited to files that actually exist
// in that directory, so no image path is ever generated for a missing file.
//
// Verified against the real contents of public/item-images/:
//   - 47 image files + image-dimensions.csv (metadata, not an image)
//   - filenames match item codes exactly (covered by test/images.test.js)
//   - extensions: .jpg for 44 items, .png for beefsteak-rice, rice-tapa, royal
//
// The fallback catalog and image tests preserve the reconciled id -> asset
// mapping; live menu data remains authoritative whenever it supplies image.
export const LOCAL_IMAGES = {
  "baked-macaroni": "/item-images/baked-macaroni.jpg",
  "beef-burger": "/item-images/beef-burger.jpg",
  "beefsteak-rice": "/item-images/beefsteak-rice.png",
  "carbonara": "/item-images/carbonara.jpg",
  "cheese-fries": "/item-images/cheese-fries.jpg",
  "cheese-sticks": "/item-images/cheese-sticks.jpg",
  "chicken-1pc": "/item-images/chicken-1pc.jpg",
  "chicken-2pc": "/item-images/chicken-2pc.jpg",
  "chicken-burger": "/item-images/chicken-burger.jpg",
  "chicken-fillet": "/item-images/chicken-fillet.jpg",
  "chicken-karaage": "/item-images/chicken-karaage.jpg",
  "chicken-orange": "/item-images/chicken-orange.jpg",
  "chicken-poppers": "/item-images/chicken-poppers.jpg",
  "chicken-rice": "/item-images/chicken-rice.jpg",
  "chicken-tenders": "/item-images/chicken-tenders.jpg",
  "chicken-teriyaki": "/item-images/chicken-teriyaki.jpg",
  "choco-float": "/item-images/choco-float.jpg",
  "chocolate-cake": "/item-images/chocolate-cake.jpg",
  "coke": "/item-images/coke.jpg",
  "coke-float": "/item-images/coke-float.jpg",
  "double-cheese": "/item-images/double-cheese.jpg",
  "egg-sandwich": "/item-images/egg-sandwich.jpg",
  "egg-sandwich-cheese": "/item-images/egg-sandwich-cheese.jpg",
  "fried-noodle-regular": "/item-images/fried-noodle-regular.jpg",
  "fried-noodles-egg": "/item-images/fried-noodles-egg.jpg",
  "friedchicken-rice": "/item-images/friedchicken-rice.jpg",
  "fries": "/item-images/fries.jpg",
  "hash-browns": "/item-images/hash-browns.jpg",
  "hotdog-overload": "/item-images/hotdog-overload.jpg",
  "hotdog-sandwich": "/item-images/hotdog-sandwich.jpg",
  "ice-cream": "/item-images/ice-cream.jpg",
  "iced-tea": "/item-images/iced-tea.jpg",
  "lemonade": "/item-images/lemonade.jpg",
  "mountain-dew": "/item-images/mountain-dew.jpg",
  "nachos": "/item-images/nachos.jpg",
  "nuggets": "/item-images/nuggets.jpg",
  "rice-lechon": "/item-images/rice-lechon.jpg",
  "rice-pork": "/item-images/rice-pork.jpg",
  "rice-porkchop": "/item-images/rice-porkchop.jpg",
  "rice-sisig": "/item-images/rice-sisig.jpg",
  "rice-tapa": "/item-images/rice-tapa.png",
  "royal": "/item-images/royal.png",
  "spaghetti": "/item-images/spaghetti.jpg",
  "sprite": "/item-images/sprite.jpg",
  "steamed-rice": "/item-images/steamed-rice.jpg",
  "sundae": "/item-images/sundae.jpg",
  "water": "/item-images/water.jpg"
};

// Return the root-relative local image URL for a menu item id, or null when no
// local asset exists for that id. Never returns a path for a nonexistent file.
export function localImageUrl(id) {
  return LOCAL_IMAGES[id] ?? null;
}

// Ordered candidate image sources for an item (pure, testable).
// `erpnext` is the ERPNext image URL (may be null); `local` is the matching
// /item-images/<id>.<ext> asset URL (may be null). The fallback chain is:
//   erpnext -> local -> category placeholder.
export function imageSources(item) {
  const erpnext = item && item.image ? String(item.image) : null;
  const local = item ? localImageUrl(item.id) : null;
  return { erpnext, local };
}
