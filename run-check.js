import { createHash } from "node:crypto";

export function runPlan(report, manifest) {
  const id = createHash("sha256").update(JSON.stringify({ version: 1, manifest, report })).digest("hex");
  const stages = [
    ...report.buildPlan.stages.map(projects => ({ kind: "build", projects })),
    ...report.stages.map(projects => ({ kind: "test", projects })),
  ];
  return { id, stages };
}

const outcomes = {
  build: ["built", "restored", "failed", "cancelled"],
  test: ["passed", "failed", "cancelled"],
};
const taskKey = (kind, project) => JSON.stringify([kind, project]);
const validTime = value => Number.isSafeInteger(value) && value >= 0;

export function checkRun(expected, receipt) {
  if (receipt?.plan_id !== expected.id) throw new Error("Execution receipt does not match this plan");
  if (!Array.isArray(receipt.steps)) throw new Error("Execution receipt requires a steps array");

  const required = new Set(expected.stages.flatMap(({ kind, projects }) => projects.map(project => taskKey(kind, project))));
  const results = new Map();
  for (const step of receipt.steps) {
    const { kind, project, status, started_ms, finished_ms } = step ?? {};
    const key = taskKey(kind, project);
    if (!required.has(key) || results.has(key)) throw new Error("Unexpected or repeated execution step");
    if (!outcomes[kind].includes(status) || !validTime(started_ms) || !validTime(finished_ms) || finished_ms < started_ms)
      throw new Error(`Invalid execution result for ${kind} ${project}`);
    results.set(key, step);
  }

  const issues = [];
  const stages = [];
  let closedThrough = 0;
  let firstBlocked = null;
  for (const { kind, projects } of expected.stages) {
    const stage = stages.length + 1;
    const before = issues.length;
    let finishedAt = closedThrough;
    let succeeded = 0;
    for (const project of projects) {
      const step = results.get(taskKey(kind, project));
      if (!step) {
        issues.push({ stage, kind, project, code: "missing" });
        continue;
      }
      if (step.status === "failed" || step.status === "cancelled") {
        issues.push({ stage, kind, project, code: "unsuccessful", status: step.status });
      } else {
        succeeded++;
      }
      if (firstBlocked !== null) {
        issues.push({ stage, kind, project, code: "prerequisite_incomplete", prerequisite_stage: firstBlocked });
      } else if (step.started_ms < closedThrough) {
        issues.push({ stage, kind, project, code: "started_too_early", earliest_start_ms: closedThrough });
      }
      finishedAt = Math.max(finishedAt, step.finished_ms);
    }
    const cleared = issues.length === before && firstBlocked === null;
    stages.push({ stage, kind, expected: projects.length, succeeded, cleared });
    if (cleared) closedThrough = finishedAt;
    else firstBlocked ??= stage;
  }
  return { plan_id: expected.id, ready: issues.length === 0, stages, issues };
}
