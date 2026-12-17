const naiveDateTime = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

export function normalizeUtcTimestamp(value) {
  if (typeof value !== "string") return value;
  const match = naiveDateTime.exec(value);
  return match ? `${match[1]}T${match[2]}Z` : value;
}
