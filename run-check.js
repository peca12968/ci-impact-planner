import { createHash } from "node:crypto";
import { executionPlan, fingerprintInput } from "./run-result.js";

export { checkRun } from "./run-result.js";

export function runPlan(report, manifest) {
  const id = createHash("sha256").update(fingerprintInput(report, manifest)).digest("hex");
  return executionPlan(report, id);
}
