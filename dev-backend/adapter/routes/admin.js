import { erp } from "../erpnext.js";
import { sendError } from "../server-helpers.js";

export async function getAdminOverview(req, res) {
  try {
    const overview = await erp(
      "/api/method/crispy_haven.api.get_application_admin_overview",
      {},
      fetch,
      req.user.frappeSessionCookie
    );
    return res.json(overview);
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      return sendError(res, 403, "Application administrator access is required.", {}, "FORBIDDEN");
    }
    return sendError(res, 503, "The admin overview is temporarily unavailable.", {}, "ADMIN_OVERVIEW_UNAVAILABLE");
  }
}
