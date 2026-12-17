export function getKdsActionLabel(state) {
  if (state === "received") return "Start preparing";
  if (state === "preparing") return "Mark ready";
  return "Update";
}

export function getOrderCardToneClass(state) {
  if (state === "received") return "kds-card--received";
  if (state === "preparing") return "kds-card--preparing";
  if (state === "ready") return "kds-card--ready";
  return "kds-card--neutral";
}

export function getOrderAgeLabel(createdAt, now) {
  const date = new Date(createdAt || now).getTime();
  const elapsedMinutes = Math.max(0, Math.round((now - date) / 60000));
  if (elapsedMinutes < 1) return "Just now";
  return `${elapsedMinutes} min`;
}
