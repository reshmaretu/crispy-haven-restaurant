import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const httpEvidencePath = process.env.M5_HTTP_EVIDENCE;
const outputPath = process.env.M5_ADAPTER_RECOVERY_EVIDENCE;
const evidence = {
  run_id: process.env.M5_RUN_ID || null,
  restarted_service: "test-adapter",
  status: null,
  expected_order_number: null,
  returned_order_number: null,
  passed: false,
  failure: null
};

try {
  if (!httpEvidencePath || !outputPath || !process.env.M5_KONG_ORIGIN || !process.env.M5_ITEM_CODE) {
    throw new Error("Adapter recovery evidence environment is incomplete.");
  }

  const httpEvidence = JSON.parse(readFileSync(httpEvidencePath, "utf8"));
  const original = httpEvidence.business;
  if (!original?.client_reference || !original?.public_order_number) {
    throw new Error("The completed business order is missing recovery identifiers.");
  }
  evidence.expected_order_number = original.public_order_number;

  const response = await fetch(`${process.env.M5_KONG_ORIGIN}/api/v1/orders`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      orderType: "take-out",
      clientRef: original.client_reference,
      items: [{ id: process.env.M5_ITEM_CODE, quantity: 2 }]
    })
  });
  evidence.status = response.status;
  const payload = await response.json().catch(() => null);
  evidence.returned_order_number = payload?.orderId || null;
  evidence.passed =
    response.status === 201 &&
    evidence.returned_order_number === evidence.expected_order_number;
  if (!evidence.passed) {
    throw new Error(
      `Replay returned HTTP ${response.status} and order ${evidence.returned_order_number || "none"}.`
    );
  }
} catch (error) {
  evidence.failure = error.message;
  process.exitCode = 1;
} finally {
  if (outputPath) {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  }
  console.log(JSON.stringify({ evidence: outputPath, summary: evidence }, null, 2));
}
