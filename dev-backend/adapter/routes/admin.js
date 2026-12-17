/* =====================================================================
  Admin route controller (placeholder - unimplemented)
  ===================================================================== */

import { sendError } from "../server-helpers.js";

/**
 * All /api/v1/admin/* routes return 501. Admin functions are not implemented
 * on the real backend yet. This placeholder is intentionally documented as
 * unimplemented and must not be described as a working admin API.
 */
export function adminNotImplemented(_req, res) {
  return sendError(
    res,
    501,
    "Admin functions are not implemented on the real backend yet.",
    {},
    "ADMIN_NOT_IMPLEMENTED"
  );
}
