import { randomUUID } from "node:crypto";
import { erp, resource } from "../erpnext.js";
import { issueToken, mapAdapterRole } from "../auth.js";
import { saveFrappeSession, deleteFrappeSession } from "../frappe-session-store.js";
import { releaseLoginAttempt, reserveLoginAttempt } from "../request-limits.js";
import { fail, sendError } from "../server-helpers.js";

const erpnextUrl = (process.env.ERPNEXT_URL || "http://erpnext-backend:8000").replace(/\/$/, "");
const erpnextSite = process.env.ERPNEXT_SITE || "site1.local";

export function extractFrappeSid(headers) {
  const cookies = typeof headers?.getSetCookie === "function"
    ? headers.getSetCookie()
    : [headers?.get?.("set-cookie") || ""];
  const sid = cookies
    .flatMap((cookie) => String(cookie).split(/,(?=\s*[^;,\s]+=)/))
    .map((cookie) => cookie.trim().match(/^sid=([^;,\s]+)/)?.[1])
    .find((value) => value && value.toLowerCase() !== "guest");
  return sid ? `sid=${sid}` : null;
}

export async function login(req, res) {
  const username = String(req.body?.username || "");
  let loginAttempt;
  try {
    loginAttempt = await reserveLoginAttempt(
      username,
      req.ip || req.socket?.remoteAddress || "unknown"
    );
  } catch (error) {
    return fail(res, error, 503, "Authentication is temporarily unavailable.", "LOGIN_RATE_LIMIT_UNAVAILABLE");
  }
  if (!loginAttempt.allowed) {
    res.setHeader?.("Retry-After", String(loginAttempt.retryAfterSeconds));
    return sendError(
      res,
      429,
      "The login attempt limit was reached. Try again later.",
      {},
      "LOGIN_RATE_LIMITED"
    );
  }

  let frappeSessionCookie = null;
  let sessionId = null;
  let sessionStored = false;
  let logoutAttempted = false;
  let failedAuthentication = false;

  try {
    const password = String(req.body?.password || "");
    if (!username || !password) {
      failedAuthentication = true;
      return sendError(res, 401, "Wrong username or password.", {}, "AUTHENTICATION_FAILED");
    }

    const response = await fetch(`${erpnextUrl}/api/method/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Frappe-Site-Name": erpnextSite
      },
      body: JSON.stringify({ usr: username, pwd: password })
    });
    if (!response.ok) {
      failedAuthentication = true;
      return sendError(res, 401, "Wrong username or password.", {}, "AUTHENTICATION_FAILED");
    }

    frappeSessionCookie = extractFrappeSid(response.headers);
    if (!frappeSessionCookie) {
      failedAuthentication = true;
      return sendError(res, 401, "Wrong username or password.", {}, "AUTHENTICATION_FAILED");
    }

    const user = await erp(
      `${resource("User")}/${encodeURIComponent(username)}`,
      {},
      fetch,
      frappeSessionCookie
    );
    const roles = await erp(
      "/api/method/crispy_haven.api.get_adapter_roles",
      {},
      fetch,
      frappeSessionCookie
    );
    const role = mapAdapterRole(roles);
    if (!role) {
      failedAuthentication = true;
      logoutAttempted = true;
      await revokeFrappeSession(frappeSessionCookie);
      return sendError(res, 401, "Wrong username or password.", {}, "AUTHENTICATION_FAILED");
    }

    sessionId = randomUUID();
    const sessionCreatedAt = Date.now();
    await saveFrappeSession(sessionId, frappeSessionCookie, sessionCreatedAt);
    sessionStored = true;
    const canonicalUsername = user.name || username;
    const token = issueToken({
      name: user.full_name || canonicalUsername,
      username: canonicalUsername,
      role,
      sessionId,
      sessionCreatedAt
    });
    await releaseLoginAttempt(loginAttempt);
    loginAttempt = null;
    return res.json({
      token,
      user: { name: user.full_name || canonicalUsername, username: canonicalUsername, role }
    });
  } catch (error) {
    if (sessionId && sessionStored) {
      try {
        await deleteFrappeSession(sessionId);
      } catch (cleanupError) {
        console.error("[auth] could not remove an incomplete Frappe session:", cleanupError.message);
      }
    }
    if (frappeSessionCookie && !logoutAttempted) {
      try {
        await revokeFrappeSession(frappeSessionCookie);
      } catch (cleanupError) {
        console.error("[auth] could not revoke an incomplete Frappe login:", cleanupError.message);
      }
    }
    if (loginAttempt && !failedAuthentication) {
      try {
        await releaseLoginAttempt(loginAttempt);
      } catch (limitError) {
        console.error("[auth] could not release an incomplete login-attempt reservation:", limitError.message);
        return sendError(
          res,
          503,
          "Authentication is temporarily unavailable.",
          {},
          "LOGIN_RATE_LIMIT_UNAVAILABLE"
        );
      }
    }
    return fail(res, error, 502, "ERPNext authentication is unavailable.", "AUTH_PROVIDER_UNAVAILABLE");
  }
}

export async function refresh(req, res) {
  if (
    !req.user?.sessionId ||
    !Number.isSafeInteger(req.user?.sessionCreatedAt) ||
    !req.user?.role
  ) {
    return sendError(res, 401, "Please sign in again.", {}, "AUTHENTICATION_REQUIRED");
  }
  const user = req.user;
  return res.json({
    token: issueToken(user),
    user: {
      name: user.name,
      username: user.username || user.name,
      role: user.role
    }
  });
}

export async function logout(req, res) {
  try {
    await deleteFrappeSession(req.user.sessionId);
    const response = await fetch(`${erpnextUrl}/api/method/logout`, {
      method: "POST",
      headers: {
        Cookie: req.user.frappeSessionCookie,
        "X-Frappe-Site-Name": erpnextSite
      }
    });
    if (!response.ok) {
      return fail(
        res,
        new Error("Frappe logout failed."),
        502,
        "Could not end the Frappe session.",
        "SESSION_LOGOUT_FAILED"
      );
    }
    return res.json({});
  } catch (error) {
    return fail(res, error, 502, "Could not end the Frappe session.", "SESSION_LOGOUT_FAILED");
  }
}

async function revokeFrappeSession(cookie) {
  const response = await fetch(`${erpnextUrl}/api/method/logout`, {
    method: "POST",
    headers: { Cookie: cookie, "X-Frappe-Site-Name": erpnextSite }
  });
  if (!response.ok) throw new Error("Frappe logout failed while rejecting the login.");
}
