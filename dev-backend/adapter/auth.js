import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import {
  jwtAudience,
  jwtIssuer,
  jwtKey,
  jwtKeyring,
  jwtSecret
} from "./config.js";
import { erp } from "./erpnext.js";
import {
  deleteFrappeSession,
  getFrappeSessionState
} from "./frappe-session-store.js";
import { consumeAuthenticatedRequest } from "./request-limits.js";
import { sendError } from "./server-helpers.js";

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const MAX_SESSION_LIFETIME_SECONDS = 12 * 60 * 60;

export const ROLE_MAP = {
  "Cashier User": "cashier",
  Cashier: "cashier",
  "Kitchen Staff User": "kitchen_staff",
  "Kitchen Staff": "kitchen_staff",
  "Crispy Haven Application Admin": "administrator"
};

export const roles = {
  administrator: ["administrator"],
  cashier: ["cashier"],
  kitchen: ["kitchen_staff"],
  staff: ["cashier", "kitchen_staff"],
  authenticated: ["cashier", "kitchen_staff", "administrator"]
};

export const hasRole = (user, ...required) =>
  required.includes(user.role);

export function mapAdapterRole(frappeRoles) {
  if (!Array.isArray(frappeRoles)) return null;

  const mapped = new Set();
  for (const role of frappeRoles) {
    // Frappe includes these implicit roles in get_roles(); they grant no app capability.
    if (role === "All" || role === "Guest") continue;
    if (!Object.prototype.hasOwnProperty.call(ROLE_MAP, role)) return null;
    mapped.add(ROLE_MAP[role]);
  }

  return mapped.size === 1 ? [...mapped][0] : null;
}

export function issueToken(user) {
  if (
    !user?.sessionId ||
    !user?.username ||
    !user?.role ||
    !Number.isSafeInteger(user.sessionCreatedAt)
  ) {
    throw new TypeError("An authenticated Frappe session is required to issue an Adapter token.");
  }
  const now = Math.floor(Date.now() / 1000);
  const sessionStartedAt = Math.floor(user.sessionCreatedAt / 1000);
  const sessionExpiresAt = sessionStartedAt + MAX_SESSION_LIFETIME_SECONDS;
  const expiresIn = Math.min(ACCESS_TOKEN_TTL_SECONDS, sessionExpiresAt - now);
  if (expiresIn <= 0 || sessionStartedAt > now) {
    throw new TypeError("The authenticated Frappe session has expired.");
  }
  return jwt.sign(
    {
      key: jwtKey,
      name: user.name,
      username: user.username,
      role: user.role,
      sessionId: user.sessionId,
      sessionStartedAt
    },
    jwtSecret,
    {
      algorithm: "HS256",
      audience: jwtAudience,
      issuer: jwtIssuer,
      subject: user.username,
      expiresIn,
      jwtid: randomUUID(),
      header: { kid: jwtKey }
    }
  );
}

export function auth(requiredRoles = roles.staff) {
  return async (req, res, next) => {
    const value = req.get("authorization") || "";
    if (!value.startsWith("Bearer ")) {
      return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
    }

    let user;
    try {
      const token = value.slice(7);
      const decoded = jwt.decode(token, { complete: true });
      const keyId = decoded?.header?.kid;
      const secret = jwtKeyring.get(keyId);
      if (
        decoded?.header?.alg !== "HS256" ||
        typeof keyId !== "string" ||
        !secret ||
        decoded?.payload?.key !== keyId
      ) {
        return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
      }
      user = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        audience: jwtAudience,
        issuer: jwtIssuer
      });
    } catch {
      return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
    }

    if (
      typeof user.sub !== "string" ||
      !user.sub ||
      user.username !== user.sub ||
      typeof user.sessionId !== "string" ||
      !user.sessionId ||
      typeof user.jti !== "string" ||
      !user.jti ||
      !Number.isSafeInteger(user.iat) ||
      !Number.isSafeInteger(user.exp) ||
      user.exp - user.iat > ACCESS_TOKEN_TTL_SECONDS ||
      !Number.isSafeInteger(user.sessionStartedAt) ||
      user.sessionStartedAt > user.iat ||
      user.iat - user.sessionStartedAt >= MAX_SESSION_LIFETIME_SECONDS
    ) {
      return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
    }

    let session;
    try {
      session = await getFrappeSessionState(user.sessionId);
    } catch {
      return sendError(
        res,
        503,
        "Authentication is temporarily unavailable.",
        {},
        "SESSION_STORE_UNAVAILABLE"
      );
    }
    if (
      !session ||
      Math.floor(session.createdAt / 1000) !== user.sessionStartedAt ||
      Date.now() >= (user.sessionStartedAt + MAX_SESSION_LIFETIME_SECONDS) * 1000
    ) {
      if (session) await deleteFrappeSession(user.sessionId);
      return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
    }

    let requestLimit;
    try {
      requestLimit = await consumeAuthenticatedRequest(user.sub);
    } catch {
      return sendError(
        res,
        503,
        "Request protection is temporarily unavailable.",
        {},
        "RATE_LIMIT_UNAVAILABLE"
      );
    }
    if (!requestLimit.allowed) {
      res.setHeader?.("Retry-After", String(requestLimit.retryAfterSeconds));
      return sendError(
        res,
        429,
        "The authenticated request limit was reached.",
        {},
        "AUTHENTICATED_RATE_LIMIT"
      );
    }

    let currentRoles;
    try {
      currentRoles = await erp(
        "/api/method/crispy_haven.api.get_adapter_roles",
        {},
        fetch,
        session.cookie
      );
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        await deleteFrappeSession(user.sessionId);
        return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
      }
      return sendError(
        res,
        503,
        "Authentication is temporarily unavailable.",
        {},
        "SESSION_REVALIDATION_FAILED"
      );
    }
    const currentRole = mapAdapterRole(currentRoles);
    if (!currentRole || currentRole !== user.role) {
      await deleteFrappeSession(user.sessionId);
      return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
    }
    if (!requiredRoles.includes(currentRole)) {
      return sendError(res, 403, "You don't have access to this.", {}, "FORBIDDEN");
    }

    req.user = {
      ...user,
      sessionCreatedAt: session.createdAt,
      frappeSessionCookie: session.cookie
    };
    return next();
  };
}

export function optionalAuth(requiredRoles = roles.staff) {
  const authenticate = auth(requiredRoles);
  return (req, res, next) => {
    if (!req.get("authorization")) return next();
    return authenticate(req, res, next);
  };
}
