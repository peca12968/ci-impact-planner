import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { assessRelease, releaseTarget } from "../release-check.js";
import { collectRelease, readBranchCommit } from "../release-github.js";

const fixtures = JSON.parse(await readFile(new URL("../examples/release-samples.json", import.meta.url), "utf8"));
const { target, evidence: stale } = fixtures.stale;
const { evidence: exact } = fixtures.verified;
const { evidence: pending } = fixtures.pending;
const { evidence: diverged } = fixtures.diverged;
const run = exact.runs[0];

test("decisions keep CI completion separate from what the site actually serves", () => {
  const matches = Object.fromEntries(Object.entries(fixtures).map(([key, { target, evidence }]) =>
    [key, assessRelease(target, evidence).decision]));
  assert.deepEqual(matches, {
    stale:"waiting_for_deploy", verified:"verified", pending:"waiting_for_ci", diverged:"blocked", requiredSkipped:"blocked",
  });
  assert.equal("jobChecks" in assessRelease(target, exact), false);
  assert.equal(assessRelease(target, { runs:[run] }).decision, "needs_evidence");
  assert.equal(assessRelease(target, { ...exact, artifact:{ ...exact.artifact, repository:"other/release-app" } }).deployment.status,
    "wrong_repository");
  assert.equal(assessRelease(target, { ...exact, artifact:{ ...exact.artifact, repository:"release-app" } }).deployment.status,
    "invalid");
});

test("a mismatch without exact and consistent compare evidence stays unverified", () => {
  for (const patch of [{ base:target.commit }, { head:stale.artifact.commit }, { mergeBase:target.commit },
    { ahead:0 }, { behind:1 }, { repository:"other/release-app" }]) {
    const report = assessRelease(target, { ...stale, comparison:{ ...stale.comparison, ...patch } });
    assert.equal(report.deployment.status, "unknown");
    assert.equal(report.decision, "needs_evidence");
  }
  const newer = assessRelease(target, { ...stale, comparison:{
    ...stale.comparison, mergeBase:target.commit, status:"behind", ahead:0, behind:5,
  } });
  assert.equal(newer.deployment.status, "newer");
  assert.equal(newer.decision, "blocked");
});

test("old successful commits, forks and different trigger types cannot authorize a release", () => {
  const invalid = [{ head_sha:stale.artifact.commit }, { head_branch:"develop" }, { event:"pull_request" },
    { path:".github/workflows/other.yml" }, { repository:"example/another" }, { head_repository:"fork/release-app" }];
  for (const patch of invalid) {
    const report = assessRelease(target, { ...exact, runs:[{ ...run, ...patch }] });
    assert.equal(report.ci.status, "unmatched");
    assert.equal(report.decision, "needs_evidence");
  }
  assert.equal(assessRelease(target, { ...exact, runs:[{ ...run, conclusion:"skipped" }] }).decision, "blocked");
});

test("a newer run or attempt takes priority, including incomplete and contradictory records", () => {
  const late = { ...run, id:25, run_number:12, status:"in_progress", conclusion:null };
  const result = assessRelease(target, { ...exact, runs:[run, late] });
  assert.equal(result.ci.id, 25);
  assert.equal(result.decision, "waiting_for_ci");
  assert.equal(assessRelease(target, { ...exact, runs:[late, run] }).decision, "waiting_for_ci");
  assert.equal(assessRelease(target, { ...pending, runs:[...pending.runs].reverse() }).ci.attempt, 2);
  assert.equal(assessRelease(target, { ...exact, runs:[run, { ...late, run_attempt:null }] }).ci.status, "unknown");
  assert.equal(assessRelease(target, { ...exact, runs:[run, { ...run, conclusion:"failure" }] }).ci.status, "unknown");
});

test("target prevents ambiguous commit identifiers and unsuitable API paths", () => {
  assert.equal(releaseTarget({ ...target, repository:"Example/Release-App", commit:target.commit.toUpperCase() }).repository,
    "example/release-app");
  for (const patch of [{ repository:"example/.." }, { commit:"b".repeat(7) }, { commit:"0".repeat(40) }, { branch:"main/../test" },
    { workflow:"../../../other.yml" }]) {
    assert.throws(() => releaseTarget({ ...target, ...patch }), TypeError);
  }
});

test("GitHub collector binds the exact compare and CI endpoints, then uses the same gate", async () => {
  const hits = [];
  const fetcher = async (url, init) => {
    const request = new URL(url);
    assert.equal(request.origin, "https://api.github.com");
    assert.equal(init.redirect, "error");
    hits.push(request);
    if (request.pathname.endsWith("/commits/main")) return Response.json({ sha:target.commit });
    if (request.pathname.includes("/compare/")) {
      return Response.json({
        status:"ahead", base_commit:{ sha:stale.artifact.commit }, merge_base_commit:{ sha:stale.artifact.commit },
        ahead_by:2, behind_by:0,
      });
    }
    return Response.json({ workflow_runs:[{
      ...run, repository:{ full_name:target.repository }, head_repository:{ full_name:target.repository },
    }] });
  };
  assert.equal(await readBranchCommit(target, fetcher), target.commit);
  const response = await collectRelease(target, stale.artifact, fetcher);
  assert.deepEqual(response.notices, []);
  assert.equal(assessRelease(target, response.evidence).decision, "waiting_for_deploy");
  const ci = hits.find(request => request.pathname.includes("/actions/"));
  assert.equal(ci.pathname, "/repos/example/release-app/actions/workflows/system.yml/runs");
  assert.equal(ci.searchParams.get("head_sha"), target.commit);
  assert.equal(ci.searchParams.get("event"), "push");
  assert.equal(ci.searchParams.get("branch"), "main");
  assert.equal(hits.find(request => request.pathname.includes("/compare/")).pathname,
    "/repos/example/release-app/compare/" + stale.artifact.commit + "..." + target.commit);
});

test("failed requests leave evidence incomplete and do not mark a site verified", async () => {
  const result = await collectRelease(target, stale.artifact, async url =>
    url.includes("/compare/") ? new Response(null,{ status:404 }) : new Response(null,{ status:403 }));
  assert.equal(result.notices.length, 2);
  assert.equal(assessRelease(target, result.evidence).decision, "needs_evidence");
  await assert.rejects(() => readBranchCommit(target, async () => new Response(null,{ status:403 })), /HTTP 403/);
});

test("required jobs distinguish success from skipped, failed and missing in a green workflow", () => {
  const { target, evidence } = fixtures.requiredSkipped;
  const { jobReport } = evidence;
  const check = jobs => assessRelease(target, { ...evidence, jobReport:{ ...jobReport, jobs, totalCount:jobs.length } });
  const [linux, windows] = jobReport.jobs;
  assert.deepEqual(check([linux, windows]).jobChecks.map(job => job.status), ["success", "skipped"]);
  assert.equal(check([linux, windows]).decision, "blocked");
  assert.equal(check([linux, { ...windows, conclusion:"failure" }]).decision, "blocked");
  assert.equal(check([linux, { ...windows, conclusion:"neutral" }]).decision, "blocked");
  const matching = [linux, { ...windows, conclusion:"success" }];
  assert.equal(check(matching).decision, "verified");
  assert.equal(check([linux]).jobChecks[1].status, "missing");
  assert.equal(check([linux]).decision, "needs_evidence");
  assert.equal(check([...matching, { ...linux, id:1234 }]).jobChecks[0].status, "ambiguous");
  assert.equal(check([...matching, { ...linux, id:1234 }]).decision, "needs_evidence");
  assert.equal(check([linux, { ...windows, status:"in_progress", conclusion:null }]).decision, "waiting_for_ci");
  assert.equal(assessRelease({ ...target, requiredJobs:[] }, evidence).decision, "verified");
});

test("old, contradictory or partial job lists cannot verify the latest attempt", () => {
  const { target, evidence } = fixtures.requiredSkipped;
  const { jobReport } = evidence;
  const jobs = jobReport.jobs.map(job => ({ ...job, conclusion:"success" }));
  const check = (patch, runs = evidence.runs) => assessRelease(target, { ...evidence,
    runs, jobReport:{ ...jobReport, jobs, ...patch },
  });
  assert.equal(check({}).decision, "verified");
  const later = { ...run, run_attempt:2 };
  assert.equal(check({}, [run, later]).ci.attempt, 2);
  assert.equal(check({}, [run, later]).ci.url, "https://github.com/example/release-app/actions/runs/24/attempts/2");
  assert.equal(check({}, [run, later]).decision, "needs_evidence");
  for (const patch of [{ repository:"other/repo" }, { runId:999 }, { totalCount:3 },
    { jobs:[jobs[0], { ...jobs[1], id:jobs[0].id }] }, { jobs:[jobs[0], { ...jobs[1], run_attempt:2 }] },
    { jobs:[jobs[0], { ...jobs[1], head_sha:stale.artifact.commit }] }]) {
    assert.equal(check(patch).decision, "needs_evidence");
    assert.ok(check(patch).jobChecks.every(job => job.status === "unavailable"));
  }
  for (const requiredJobs of [null, "verify", ["same", "same"], ["two\nlines"], ["  "], Array(21).fill("job")]) {
    assert.throws(() => releaseTarget({ ...target, requiredJobs }), TypeError);
  }
});

test("GitHub fetches every job page from the selected attempt and fails closed on partial API results", async () => {
  const { target, evidence } = fixtures.requiredSkipped;
  const latest = { ...run, run_attempt:3, repository:{ full_name:target.repository },
    head_repository:{ full_name:target.repository } };
  const jobs = evidence.jobReport.jobs.map((job, index) =>
    ({ ...job, id:1000 + index, run_attempt:3, conclusion:"success" }));
  const other = Array.from({ length:99 }, (_, index) => ({ ...jobs[0], id:2000 + index, name:"other " + index }));
  const paths = [];
  const fetchJobs = broken => async url => {
    const request = new URL(url);
    if (request.pathname.includes("/workflows/")) return Response.json({ workflow_runs:[latest] });
    assert.equal(request.pathname, "/repos/example/release-app/actions/runs/24/attempts/3/jobs");
    assert.equal(request.searchParams.get("per_page"), "100");
    const page = Number(request.searchParams.get("page"));
    paths.push(page);
    if (page === 1) return Response.json({ total_count:101, jobs:[jobs[0], ...other] });
    assert.equal(page, 2);
    return broken ? Response.json({ total_count:101, jobs:[] }) : Response.json({ total_count:101, jobs:[jobs[1]] });
  };
  const complete = await collectRelease(target, exact.artifact, fetchJobs(false));
  assert.deepEqual(paths, [1, 2]);
  assert.deepEqual(complete.notices, []);
  assert.equal(assessRelease(target, complete.evidence).decision, "verified");
  const partial = await collectRelease(target, exact.artifact, fetchJobs(true));
  assert.deepEqual(partial.notices, ["必跑作業未取得。GitHub 未回傳完整且一致的作業清單。"]);
  assert.equal(assessRelease(target, partial.evidence).decision, "needs_evidence");
});
