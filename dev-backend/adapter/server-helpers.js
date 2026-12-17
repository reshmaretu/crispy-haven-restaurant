export class HttpError extends Error {
  constructor(status, message, data = {}, code = null) {
    super(message);
    this.status = status;
    this.data = data;
    this.code = code || data.code || null;
  }
}

const STATUS_ERROR_CODES = {
  400: "BAD_REQUEST",
  401: "AUTHENTICATION_REQUIRED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "STATE_CONFLICT",
  413: "REQUEST_TOO_LARGE",
  422: "INVALID_REQUEST",
  429: "RATE_LIMITED",
  501: "NOT_IMPLEMENTED",
  502: "UPSTREAM_FAILURE",
  503: "DEPENDENCY_UNAVAILABLE"
};

function canonicalErrorCode(status, code) {
  if (status === 401 && code === "INVALID_CAPABILITY") return code;
  if (
    status === 409 &&
    (code === "IDEMPOTENCY_CONFLICT" || code === "ATTEMPT_CONFLICT")
  ) {
    return code;
  }
  if ([401, 403, 404, 409, 422, 429, 503].includes(status)) {
    return STATUS_ERROR_CODES[status];
  }
  return code || STATUS_ERROR_CODES[status] || "REQUEST_FAILED";
}

export function sendError(res, status, message, data = {}, code = null) {
  const { code: dataCode, ...details } = data || {};
  const error = {
    code: canonicalErrorCode(status, code || dataCode),
    message
  };
  if (Object.keys(details).length) error.details = details;
  return res.status(status).json({ error });
}

export function fail(
  res,
  error,
  fallbackStatus = 502,
  fallbackMessage = "The restaurant system is unavailable.",
  fallbackCode = null
) {
  if (error instanceof HttpError) {
    return sendError(
      res,
      error.status,
      error.message,
      error.data,
      error.code ||
        (error.status < 500
          ? STATUS_ERROR_CODES[error.status]
          : fallbackCode || STATUS_ERROR_CODES[error.status])
    );
  }
  console.error("[error]", error.message);
  return sendError(res, fallbackStatus, fallbackMessage, {}, fallbackCode);
}

export function bodyParseError(res, error) {
  if (error?.type === "entity.parse.failed") return sendError(res, 400, "Invalid JSON request body.");
  if (error?.type === "entity.too.large") return sendError(res, 413, "Request body is too large.");
  console.error("[request]", error?.message || error);
  return sendError(res, 400, "Invalid request.");
}
