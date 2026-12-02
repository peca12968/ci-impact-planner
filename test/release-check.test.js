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
  assert.deepEqual(matches, { stale:"waiting_for_deploy", verified:"verified", pending:"waiting_for_ci", diverged:"blocked" });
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
