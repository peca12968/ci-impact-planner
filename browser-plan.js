import { plan } from "./planner.js";
import { checkRun, executionPlan, fingerprintInput } from "./run-result.js";

export function changedPaths(input) {
  return input.split(/\r?\n/).filter(Boolean);
}

export function explainProject(manifest, paths, project) {
  return plan(manifest, paths, null, project).why;
}

export async function browserReport(manifest, paths, receipt) {
  const report = plan(manifest, paths, null, null, { buildPlan: true });
  const data = new TextEncoder().encode(fingerprintInput(report, manifest));
  const hash = await crypto.subtle.digest("SHA-256", data);
  const id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  report.runPlan = executionPlan(report, id);
  if (receipt !== undefined) report.runCheck = checkRun(report.runPlan, receipt);
  return report;
}
