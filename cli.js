import {readFileSync} from "node:fs";
import {plan} from "./planner.js";
import {parseGitPaths, readPullRequest, readPush, readWorktree} from "./git-input.js";
import {suiteStages} from "./suite-stages.js";
import {checkRun, runPlan} from "./run-check.js";

const usage = "Usage: node cli.js [--build-plan | --run-plan | --check-run RECEIPT] [--why PROJECT | --suites] MANIFEST [--git BASE HEAD | --push BEFORE AFTER | --worktree | --stdin0 | -- FILE ... | FILE ...]";
try {
  const input = process.argv.slice(2);
  const mode = ["--build-plan", "--run-plan", "--check-run"].includes(input[0]) ? input.shift() : null;
  const receiptPath = mode === "--check-run" ? input.shift() : null;
  if (mode === "--check-run" && !receiptPath) throw new Error(usage);
  const suites = input[0] === "--suites";
  let why = null;
  if (suites) input.shift();
  else if (input[0] === "--why") {
    input.shift();
    why = input.shift();
  }
  const [manifestPath, ...args] = input;
  if (!manifestPath) throw new Error(usage);
  let manifest, files, fullReason, comparison;
  if (args[0] === "--git" || args[0] === "--push") {
    if (args.length !== 3) throw new Error(usage);
    const readComparison = args[0] === "--git" ? readPullRequest : readPush;
    ({manifest, files, fullReason, comparison} = readComparison(manifestPath, args[1], args[2]));
  } else if (args[0] === "--worktree") {
    if (args.length !== 1) throw new Error(usage);
    ({manifest, files, fullReason, comparison} = readWorktree(manifestPath));
  } else {
    if (args[0] === "--stdin0") {
      if (args.length !== 1) throw new Error(usage);
      files = parseGitPaths(readFileSync(0));
    } else {
      files = args[0] === "--" ? args.slice(1) : args;
    }
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  }
  const report = plan(manifest, files, fullReason, why, {buildPlan: mode !== null});
  if (comparison) report.comparison = comparison;
  if (suites) report.suiteStages = suiteStages(manifest, report.stages);
  if (mode === "--run-plan" || mode === "--check-run") {
    const expected = runPlan(report, manifest);
    report.runPlan = expected;
    if (mode === "--check-run") {
      report.runCheck = checkRun(expected, JSON.parse(readFileSync(receiptPath, "utf8")));
      if (!report.runCheck.ready) process.exitCode = 1;
    }
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
