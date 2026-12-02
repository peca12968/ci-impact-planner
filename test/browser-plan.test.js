import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { browserReport, changedPaths, explainProject } from "../browser-plan.js";

const manifestFile = new URL("../examples/projects.json", import.meta.url);
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
const [{ cases }] = JSON.parse(readFileSync(new URL("../examples/run-check-demo.json", import.meta.url), "utf8"));
const paths = ["apps/web/button.ts"];

test("Web Crypto produces the same plan and receipt results as the CLI", async () => {
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  const output = spawnSync(process.execPath, [cli, "--run-plan", fileURLToPath(manifestFile), ...paths], { encoding: "utf8" });
  assert.equal(output.status, 0, output.stderr);
  assert.deepEqual(await browserReport(manifest, paths), JSON.parse(output.stdout));
  for (const { receipt, runCheck } of cases) {
    const report = await browserReport(manifest, paths, receipt);
    assert.deepEqual(report.runCheck, runCheck);
  }
  const sameImpact = await browserReport(manifest, ["apps/web/other.ts"], cases[0].receipt);
  assert.equal(sameImpact.runCheck.ready, true);
  await assert.rejects(() => browserReport(manifest, ["apps/docs/index.md"], cases[0].receipt), /does not match/);
});

test("custom input computes new stages, preserves spaces and fails safe for unowned paths", async () => {
  const personal = { projects: [
    { name: "core", dir: "packages/shared", dependencies: [] },
    { name: "dashboard", dir: "apps/panel", dependencies: ["core"] },
  ] };
  assert.deepEqual(changedPaths("apps/panel/file name.js\r\n\n engine.txt\n"), ["apps/panel/file name.js", " engine.txt"]);
  const report = await browserReport(personal, changedPaths("apps/panel/view panel.js\n"));
  assert.equal(report.selected, 1);
  assert.deepEqual(report.runPlan.stages, [
    { kind: "build", projects: ["core"] },
    { kind: "build", projects: ["dashboard"] },
    { kind: "test", projects: ["dashboard"] },
  ]);
  const full = await browserReport(personal, ["tools/pipeline.yml"]);
  assert.equal(full.mode, "full");
  assert.equal(full.selected, 2);
  assert.deepEqual(full.unowned, ["tools/pipeline.yml"]);
});

test("project explanations match CLI and stay separate from the receipt fingerprint", async () => {
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  const compare = (files, name) => {
    const native = spawnSync(process.execPath, [cli, "--why", name, fileURLToPath(manifestFile), ...files], { encoding: "utf8" });
    assert.equal(native.status, 0, native.stderr);
    const why = explainProject(manifest, files, name);
    assert.deepEqual(why, JSON.parse(native.stdout).why);
    return why;
  };
  const before = await browserReport(manifest, paths, cases[0].receipt);
  assert.equal(compare(paths, "api").selected, false);
  assert.deepEqual(compare(paths, "docs").causes, []);
  assert.deepEqual(compare(paths, "web").causes, [{ files: paths, chain: ["web"] }]);
  assert.deepEqual(compare(paths, "checkout-e2e").causes, [{ files: paths, chain: ["web", "checkout-e2e"] }]);
  const shared = ["packages/contracts/schema.json", "apps/api/tax rules.js"];
  assert.deepEqual(compare(shared, "checkout-e2e").causes, [
    { files: [shared[1]], chain: ["api", "checkout-e2e"] },
    { files: [shared[0]], chain: ["contracts", "api", "checkout-e2e"] },
  ]);
  assert.deepEqual(compare(["package-lock.json"], "docs").fullReasons, ["unowned_paths"]);
  assert.equal(compare([], "docs").selected, false);
  assert.deepEqual(await browserReport(manifest, paths, cases[0].receipt), before);
});
