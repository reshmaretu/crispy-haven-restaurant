export const peso = (n) => "₱" + (Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2));

export const clockTime = (date = new Date()) => new Date(date).toLocaleTimeString("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: true
});
