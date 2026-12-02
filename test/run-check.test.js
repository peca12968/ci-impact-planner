import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkRun } from "../run-check.js";

const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
const published = new URL("../examples/run-check-demo.json", import.meta.url);
const manifestPath = fileURLToPath(new URL("../examples/projects.json", import.meta.url));
const [{ runPlan: expected, cases }] = JSON.parse(readFileSync(published));

test("published execution receipts and exit codes come from the CLI", () => {
  const reproduction = spawnSync(process.execPath, [
    fileURLToPath(new URL("../examples/run_check_demo.mjs", import.meta.url)),
  ], { encoding: "utf8" });
  assert.equal(reproduction.status, 0, reproduction.stderr);
  assert.deepEqual(JSON.parse(reproduction.stdout), JSON.parse(readFileSync(published)));
  assert.equal(cases[0].runCheck.ready, true);
  assert.deepEqual(cases[1].runCheck.issues[0],
    { stage: 4, kind: "test", project: "web", code: "started_too_early", earliest_start_ms: 30 });
  assert(cases[2].runCheck.issues.some(issue => issue.project === "api" && issue.code === "missing"));
  assert.deepEqual(cases[3].runCheck.issues,
    [{ stage: 5, kind: "test", project: "checkout-e2e", code: "unsuccessful", status: "failed" }]);
});

test("a shuffled receipt is accepted while duplicates, foreign tasks and invalid outcomes are rejected", () => {
  const { receipt, runCheck } = cases[0];
  assert.deepEqual(checkRun(expected, { ...receipt, steps: receipt.steps.toReversed() }), runCheck);
  const [first, ...rest] = receipt.steps;
  const malformed = [
    [first, first, ...rest], [{ ...first, project: "docs" }, ...rest],
    [{ ...first, finished_ms: -1 }, ...rest], [{ ...first, started_ms: first.finished_ms + 1 }, ...rest],
    [{ ...first, status: "passed" }, ...rest],
  ];
  for (const steps of malformed) assert.throws(() => checkRun(expected, { ...receipt, steps }));
  assert.throws(() => checkRun(expected, { ...receipt, plan_id: "a".repeat(64) }), /does not match/);
});

test("an empty diff passes with an empty receipt", () => {
  const output = spawnSync(process.execPath, [cli, "--run-plan", manifestPath], { encoding: "utf8" });
  assert.equal(output.status, 0, output.stderr);
  const { runPlan: empty } = JSON.parse(output.stdout);
  assert.deepEqual(checkRun(empty, { plan_id: empty.id, steps: [] }),
    { plan_id: empty.id, ready: true, stages: [], issues: [] });
});
