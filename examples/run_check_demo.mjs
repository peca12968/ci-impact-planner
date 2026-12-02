import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const manifest = fileURLToPath(new URL("projects.json", import.meta.url));
const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
const input = [manifest, "apps/web/button.ts"];
function invoke(mode, status) {
  const execution = spawnSync(process.execPath, [cli, ...mode, ...input], { encoding: "utf8" });
  if (execution.error) throw execution.error;
  if (execution.status !== status) throw new Error(execution.stderr || `Expected exit code ${status}`);
  return JSON.parse(execution.stdout);
}

const { runPlan } = invoke(["--run-plan"], 0);
const passing = runPlan.stages.flatMap(({ kind, projects }, index) => projects.map(project => ({
  kind, project, started_ms: index * 10, finished_ms: (index + 1) * 10,
  status: kind === "test" ? "passed" : project === "api" ? "restored" : "built",
})));
const early = passing.map(step => step.kind === "test" && step.project === "web" ? { ...step, started_ms: 29 } : step);
const missing = passing.filter(step => !(step.kind === "build" && step.project === "api"));
const failed = passing.map(step => step.kind === "test" && step.project === "checkout-e2e" ? { ...step, status: "failed" } : step);
const dir = mkdtempSync(join(tmpdir(), "impact-receipt-"));
const path = join(dir, "receipt.json");
try {
  const cases = [["passing", passing, 0], ["early_test", early, 1], ["missing_build", missing, 1], ["failed_test", failed, 1]]
    .map(([scenario, steps, exit_status]) => {
      const receipt = { plan_id: runPlan.id, steps };
      writeFileSync(path, JSON.stringify(receipt));
      const { runCheck } = invoke(["--check-run", path], exit_status);
      return { scenario, exit_status, receipt, runCheck };
    });
  console.log(JSON.stringify([{ runPlan, cases }], null, 2));
} finally {
  rmSync(path, { force: true });
  rmdirSync(dir);
}
