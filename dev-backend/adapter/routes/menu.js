/* =====================================================================
  Menu route controllers
  ===================================================================== */

import { readMenu } from "../order-service.js";
import { erp, resource } from "../erpnext.js";
import {
  erpnextFrontendUrl,
  IMAGE_CONTENT_TYPES
} from "../config.js";
import { isPublicImagePath, encodeImagePath, streamWebToResponse } from "../utils.js";
import { fail, sendError } from "../server-helpers.js";

export async function getMenu(_req, res) {
  try {
    return res.json(await readMenu());
  } catch (error) {
    return fail(res, error, 502, "Could not read the ERPNext menu.", "MENU_READ_FAILED");
  }
}

export async function handleImageProxy(req, res) {
  try {
    const itemCode = String(req.params.item_code || "");
    if (!/^[a-zA-Z0-9-]+$/.test(itemCode)) {
      return sendError(res, 400, "Invalid item code.", {}, "MENU_ITEM_INVALID");
    }
    const item = await erp(`${resource("Item")}/${encodeURIComponent(itemCode)}?fields=${JSON.stringify(["image"])}`);
    if (!item || !item.image || !isPublicImagePath(item.image)) {
      return sendError(res, 404, "No image for this item.", {}, "NOT_FOUND");
    }
    const imageUrl = `${erpnextFrontendUrl}${encodeImagePath(item.image)}`;
    const signal = AbortSignal.timeout(10000);
    let imageResp;
    try {
      imageResp = await fetch(imageUrl, {
        signal,
        redirect: "manual",
        headers: {
          "X-Frappe-Site-Name": process.env.ERPNEXT_SITE || "site1.local",
          Authorization: `token ${process.env.ERPNEXT_API_KEY}:${process.env.ERPNEXT_API_SECRET}`
        }
      });
    } catch (error) {
      if (res.writableEnded) return;
      if (res.headersSent) { try { res.end(); } catch {} return; }
      return fail(res, error, 502, "Could not serve menu image.", "MENU_IMAGE_UNAVAILABLE");
    }
    if (imageResp.status >= 300 && imageResp.status < 400) {
      return sendError(res, 502, "Image proxy does not follow redirects.", {}, "MENU_IMAGE_REDIRECT_REJECTED");
    }
    if (!imageResp.ok) {
      return sendError(res, 502, "Unable to fetch image.", {}, "MENU_IMAGE_UPSTREAM_FAILED");
    }
    const contentType = imageResp.headers.get("content-type") || "";
    const mainType = contentType.split(";")[0].trim().toLowerCase();
    if (!IMAGE_CONTENT_TYPES.has(mainType)) {
      return sendError(res, 502, "Unable to serve image.", {}, "MENU_IMAGE_TYPE_UNSUPPORTED");
    }
    const contentLength = imageResp.headers.get("content-length");
    if (contentLength && Number(contentLength) > 10 * 1024 * 1024) {
      return sendError(res, 502, "Image response too large.", {}, "MENU_IMAGE_TOO_LARGE");
    }
    if (req.aborted || res.writableEnded) {
      return;
    }
    res.setHeader("Content-Type", mainType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    const body = imageResp.body;
    if (body === null) {
      return sendError(res, 502, "Unable to fetch image.", {}, "MENU_IMAGE_UPSTREAM_FAILED");
    }
    await streamWebToResponse(body, res, { signal, maxBytes: 10 * 1024 * 1024 });
  } catch (error) {
    if (res.writableEnded) return;
    if (res.headersSent) { try { res.end(); } catch {} return; }
    if (error?.status === 404) {
      return sendError(res, 404, "Menu item was not found.", {}, "NOT_FOUND");
    }
    return fail(res, error, 502, "Could not serve menu image.", "MENU_IMAGE_UNAVAILABLE");
  }
}
