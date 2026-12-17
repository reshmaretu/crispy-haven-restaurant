import test from "node:test";
import assert from "node:assert/strict";

import { isInfrastructureOnly, parseAllowedOrigins } from "./config.js";

test("infrastructure-only mode is disabled by default", () => {
  assert.equal(isInfrastructureOnly({}), false);
  assert.equal(isInfrastructureOnly({ CH_INFRASTRUCTURE_ONLY: "false" }), false);
});

test("infrastructure-only mode disables business background tasks", () => {
  assert.equal(isInfrastructureOnly({ CH_INFRASTRUCTURE_ONLY: "true" }), true);
});

test("allowed origins are parsed from comma-separated configuration", () => {
  assert.deepEqual(
    parseAllowedOrigins({
      CH_ALLOWED_ORIGINS: "http://192.168.43.20:5183, http://192.168.43.20:5184",
    }),
    [
      "http://192.168.43.20:5183",
      "http://192.168.43.20:5184",
    ]
  );
});
