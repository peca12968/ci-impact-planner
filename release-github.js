import { releaseSource, releaseTarget } from "./release-check.js";

const github = "https://api.github.com/repos/";
const sha = /^[a-f\d]{40}$/i;

async function githubJson(path, fetcher) {
  let response;
  try {
    response = await fetcher(github + path, {
      headers: { "Accept": "application/vnd.github+json" },
      redirect: "error", signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error("無法連線至 GitHub。");
  }
  if (!response.ok) throw new Error("GitHub 回傳 HTTP " + response.status + "。");
  return response.json();
}

export async function readBranchCommit(input, fetcher = fetch) {
  const spec = releaseSource(input);
  const data = await githubJson(spec.repository + "/commits/" + encodeURIComponent(spec.branch), fetcher);
  if (typeof data?.sha !== "string" || !sha.test(data.sha) || /^0+$/.test(data.sha)) throw new Error("GitHub 未回傳分支提交。");
  return data.sha.toLowerCase();
}

function runEvidence(run) {
  const { id, run_number, run_attempt, head_sha, head_branch, path, event, status, conclusion } = run ?? {};
  return {
    id, run_number, run_attempt, head_sha, head_branch, path, event, status, conclusion,
    repository: run?.repository?.full_name, head_repository: run?.head_repository?.full_name,
  };
}

export async function collectRelease(input, artifact, fetcher = fetch) {
  const spec = releaseTarget(input);
  const params = new URLSearchParams({ head_sha:spec.commit, branch:spec.branch, event:"push", per_page:"20" });
  const jobs = githubJson(spec.repository + "/actions/workflows/" + spec.workflow + "/runs?" + params, fetcher);
  const deployed = typeof artifact?.commit === "string" ? artifact.commit.toLowerCase() : "";
  const sameRepo = typeof artifact?.repository === "string" && artifact.repository.toLowerCase() === spec.repository;
  const comparison = sameRepo && sha.test(deployed) && deployed !== spec.commit
    ? githubJson(spec.repository + "/compare/" + deployed + "..." + spec.commit + "?per_page=1", fetcher)
    : Promise.resolve(null);
  const [runsResult, comparisonResult] = await Promise.allSettled([jobs, comparison]);
  const evidence = { artifact: artifact ?? null };
  const notices = [];
  if (runsResult.status === "fulfilled" && Array.isArray(runsResult.value.workflow_runs)) {
    evidence.runs = runsResult.value.workflow_runs.map(runEvidence);
  } else {
    notices.push("CI 回報未取得。" + (runsResult.reason?.message ?? ""));
  }
  if (comparisonResult.status === "fulfilled" && comparisonResult.value) {
    const data = comparisonResult.value;
    evidence.comparison = {
      repository: spec.repository, base: data.base_commit?.sha, head: spec.commit, mergeBase: data.merge_base_commit?.sha,
      status: data.status, ahead: data.ahead_by, behind: data.behind_by,
    };
  } else if (comparisonResult.status === "rejected") {
    notices.push("提交關係未取得。" + comparisonResult.reason.message);
  }
  return { evidence, notices };
}
