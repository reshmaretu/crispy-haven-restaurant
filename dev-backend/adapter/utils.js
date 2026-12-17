/* =====================================================================
  Shared pure utilities for the adapter
  ===================================================================== */

export const enc = encodeURIComponent;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const safeJson = (s, fallback) => {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
};

export const stripHtml = (s) =>
  String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/* ---------- ERPNext image path validation ---------- */

// Fully decode (bounded) so nested percent-encoding cannot hide traversal.
// Returns null when the encoding is malformed at any pass.
export const decodeFully = (value) => {
  const MAX_DECODE_PASSES = 4;
  let decoded = value;
  for (let i = 0; i < MAX_DECODE_PASSES; i++) {
    const previous = decoded;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    if (decoded === previous) return decoded; // stable, no more encoding layers
  }
  return decoded;
};

// Accept only public /files/ relative paths. Reject absolute URLs,
// protocol-relative "//" paths, "/private/files/", and any traversal.
export function isPublicImagePath(value) {
  if (!value || typeof value !== "string") return false;
  if (value.includes("\\")) return false; // reject backslashes
  if (!value.startsWith("/files/")) return false;
  if (/^https?:\/\//i.test(value)) return false;
  if (value.startsWith("//")) return false;
  if (value.startsWith("/private/files/")) return false;
  const decoded = decodeFully(value);
  if (decoded === null || decoded.includes("..")) return false;
  return true;
}

// Encode each path segment of an ERPNext image URL while preserving / separators.
// Rejects traversal in any encoding layer before re-encoding.
export function encodeImagePath(value) {
  const decoded = decodeFully(value);
  if (decoded === null || decoded.includes("..")) throw new Error("Invalid path");
  return (
    "/" +
    String(value)
      .split("/")
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join("/")
  );
}

/* ---------- HTTP stream pumping ---------- */

/**
 * Stream a fetch() web ReadableStream into the Express response, honoring
 * backpressure and client disconnects without buffering the whole body.
 */
export function streamWebToResponse(body, res, { signal, maxBytes } = {}) {
  return new Promise((resolve, reject) => {
    const reader = body.getReader();
    let released = false;
    let bytesRead = 0;
    let cleanupBackpressure = () => {};
    const release = () => {
      if (!released) { released = true; reader.releaseLock(); }
    };
    const cancel = (reason) => {
      if (reader.cancel) {
        Promise.resolve(reader.cancel(reason)).catch(() => {});
      }
      release();
    };
    const onAbort = () => {
      cleanupBackpressure();
      cancel("aborted");
      if (!res.writableEnded) { try { res.end(); } catch {} }
      reject(new Error("aborted"));
    };
    if (signal) {
      signal.addEventListener("abort", onAbort);
      if (signal.aborted) {
        onAbort();
        return;
      }
    }
    const cleanup = () => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };
    const pump = () =>
      reader.read().then(({ done, value }) => {
        if (signal && signal.aborted) {
          cancel("aborted");
          cleanup();
          if (!res.writableEnded) { try { res.end(); } catch {} }
          reject(new Error("aborted"));
          return;
        }
        if (done) {
          release();
          cleanup();
          if (!res.writableEnded) { try { res.end(); } catch {} }
          resolve();
          return;
        }
        if (res.writableEnded) {
          cancel("client disconnected");
          cleanup();
          resolve();
          return;
        }
        let chunk;
        try { chunk = Buffer.from(value); } catch (err) {
          cancel(err);
          release();
          cleanup();
          reject(err);
          return;
        }
        bytesRead += chunk.byteLength;
        if (maxBytes && bytesRead > maxBytes) {
          cancel("response too large");
          release();
          cleanup();
          if (!res.writableEnded) { try { res.end(); } catch {} }
          reject(new Error("response too large"));
          return;
        }
        if (res.writableEnded) {
          cancel("client disconnected");
          release();
          cleanup();
          resolve();
          return;
        }
        try {
          if (res.write(chunk) === false) {
            return new Promise((drainResolve, drainReject) => {
              let backpressureActive = true;
              const onDrain = () => { cleanupStream(); drainResolve(); };
              const onClose = () => { cleanupStream(); drainReject(new Error("response closed")); };
              const cleanupStream = () => {
                if (!backpressureActive) return;
                backpressureActive = false;
                res.removeListener("drain", onDrain);
                res.removeListener("close", onClose);
                res.removeListener("error", onClose);
                cleanupBackpressure = () => {};
              };
              cleanupBackpressure = () => {
                cleanupStream();
                drainReject(new Error("aborted"));
              };
              res.once("drain", onDrain);
              res.once("close", onClose);
              res.once("error", onClose);
            }).then(pump);
          }
        } catch (err) {
          cancel(err);
          release();
          cleanup();
          if (!res.writableEnded) { try { res.end(); } catch {} }
          reject(err);
          return;
        }
        pump();
      });
    pump().catch((err) => {
      cancel(err);
      release();
      cleanup();
      if (!res.writableEnded) { try { res.end(); } catch {} }
      reject(err);
    });
  });
}
