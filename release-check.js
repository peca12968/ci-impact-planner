const shaPattern = /^[a-f\d]{40}$/i;
const repoPattern = /^[a-z\d-]{1,39}\/[a-z\d._-]{1,100}$/i;
const branchPattern = /^[a-z\d_][a-z\d._/-]{0,99}$/i;
const workflowPattern = /^[a-z\d_.-]{1,100}\.ya?ml$/i;
const safeInt = value => Number.isSafeInteger(value) && value > 0;
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const canonicalRepo = value => typeof value === "string" && repoPattern.test(value) ? value.toLowerCase() : null;
const canonicalSha = value => typeof value === "string" && shaPattern.test(value) && !/^0+$/.test(value) ? value.toLowerCase() : null;

export function releaseSource(input) {
  if (!plain(input)) throw new TypeError("請提供發布目標物件。");
  const repository = canonicalRepo(input.repository);
  const { branch, workflow } = input;
  if (!repository || /\/\.{1,2}$/.test(repository)) throw new TypeError("儲存庫須填寫完整的擁有者與名稱。");
  if (typeof branch !== "string" || !branchPattern.test(branch) || branch.includes("..") || branch.endsWith("/")) {
    throw new TypeError("請輸入有效的發布分支。");
  }
  if (typeof workflow !== "string" || !workflowPattern.test(workflow)) {
    throw new TypeError("請輸入 workflow 的 YAML 檔名。");
  }
  return { repository, branch, workflow };
}

export function releaseTarget(input) {
  const source = releaseSource(input);
  const commit = canonicalSha(input.commit);
  if (!commit) throw new TypeError("候選版本須為完整的 40 位 Git SHA。");
  return { ...source, commit };
}

function deploymentFor(target, evidence) {
  if (evidence.artifact == null) return { status: "missing" };
  const { repository: rawName, commit: rawCommit } = evidence.artifact;
  const repository = canonicalRepo(rawName);
  const commit = canonicalSha(rawCommit);
  if (!repository || !commit) return { status: "invalid" };
  if (repository !== target.repository) return { status: "wrong_repository", repository, commit };
  if (commit === target.commit) return { status: "exact", repository, commit };
  const { comparison } = evidence;
  const common = canonicalSha(comparison?.mergeBase);
  const counts = Number.isSafeInteger(comparison?.ahead) && Number.isSafeInteger(comparison?.behind);
  let status = "unknown";
  if (canonicalRepo(comparison?.repository) === repository && canonicalSha(comparison?.base) === commit &&
      canonicalSha(comparison?.head) === target.commit && common && counts) {
    if (comparison.status === "ahead" && common === commit && comparison.ahead > 0 && comparison.behind === 0) {
      status = "older";
    }
    if (comparison.status === "behind" && common === target.commit && comparison.behind > 0 && comparison.ahead === 0) {
      status = "newer";
    }
    if (comparison.status === "diverged" && common !== commit && common !== target.commit &&
        comparison.ahead > 0 && comparison.behind > 0) {
      status = "diverged";
    }
  }
  return { status, repository, commit };
}

function workflowFor(target, runs) {
  if (runs == null) return { status: "missing" };
  if (!Array.isArray(runs) || runs.length > 100) throw new TypeError("CI 回報須為最多 100 筆的陣列。");
  const matches = runs.filter(run => canonicalRepo(run?.repository) === target.repository &&
    canonicalRepo(run.head_repository) === target.repository && canonicalSha(run.head_sha) === target.commit &&
    run.path === ".github/workflows/" + target.workflow && run.head_branch === target.branch && run.event === "push");
  if (!matches.length) return { status: runs.length ? "unmatched" : "missing" };
  if (!matches.every(run => safeInt(run.id) && safeInt(run.run_number) && safeInt(run.run_attempt))) return { status: "unknown" };
  matches.sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt || b.id - a.id);
  const [run, ...other] = matches;
  if (other.some(item => item.run_number === run.run_number && item.run_attempt === run.run_attempt &&
      (item.id !== run.id || item.status !== run.status || item.conclusion !== run.conclusion))) {
    return { status: "unknown" };
  }
  const status = run.status === "completed" ? (run.conclusion === "success" ? "success" : "failed") :
    ["queued", "in_progress", "requested", "waiting", "pending"].includes(run.status) ? "pending" : "unknown";
  return {
    status, id: run.id, attempt: run.run_attempt, conclusion: status === "failed" ? run.conclusion ?? null : null,
    url: "https://github.com/" + target.repository + "/actions/runs/" + run.id,
  };
}

export function assessRelease(input, evidence) {
  const target = releaseTarget(input);
  if (!plain(evidence)) throw new TypeError("請提供發布證據物件。");
  const deployment = deploymentFor(target, evidence);
  const ci = workflowFor(target, evidence.runs);
  let decision = "needs_evidence";
  if (["wrong_repository", "newer", "diverged"].includes(deployment.status) || ci.status === "failed") {
    decision = "blocked";
  } else if (["exact", "older"].includes(deployment.status)) {
    if (ci.status === "pending") decision = "waiting_for_ci";
    if (ci.status === "success") decision = deployment.status === "exact" ? "verified" : "waiting_for_deploy";
  }
  return { target, deployment, ci, decision };
}
