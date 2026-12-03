import { assessRelease, releaseTarget } from "./release-check.js";
import { collectRelease, readBranchCommit } from "./release-github.js";

const byId = id => document.getElementById(id);
const form = byId("release");
const targetKeys = ["repository","branch","workflow","commit"];
const siteTarget = {
  repository:"peca12968/ci-impact-planner", branch:"main", workflow:"system.yml",
  requiredJobs:["suite-integration", "verify (22, ubuntu-latest)", "verify (24, windows-latest)"],
};
const labels = {
  decision: {
    verified:"發布已驗證", waiting_for_ci:"等待 CI 完成", waiting_for_deploy:"CI 通過，等待部署",
    needs_evidence:"證據不足，暫無法驗證", blocked:"目前無法通過發布查核",
  },
  deployment: {
    exact:"部署提交與候選一致", older:"線上是候選提交的舊版", newer:"線上比候選提交更新",
    diverged:"部署與候選的歷史已分岔", unknown:"尚未確認兩個提交的關係",
    wrong_repository:"部署清單指向另一個儲存庫", invalid:"部署清單缺少完整庫名或 SHA", missing:"缺少部署清單",
  },
  ci: { success:"通過", failed:"未通過", pending:"執行中或排隊中", unmatched:"與候選提交、分支或流程不符",
    missing:"未取得指定流程的回報", unknown:"回報狀態未確認" },
  job: { success:"通過", skipped:"被略過", failed:"未通過", pending:"執行中或排隊中",
    missing:"本次執行缺少此作業", ambiguous:"本次執行有重複名稱", unavailable:"未取得本次作業證據", unknown:"作業結果未確認" },
};

let output, busy = false;

function targetFromForm() {
  const fields = Object.fromEntries(targetKeys.map(key => [key, byId(key).value.trim()]));
  const requiredJobs = byId("required-jobs").value.split("\n").map(name => name.trim()).filter(Boolean);
  return requiredJobs.length ? { ...fields, requiredJobs } : fields;
}

function writeInputs(target, evidence) {
  for (const key of targetKeys) byId(key).value = target[key];
  byId("required-jobs").value = (target.requiredJobs ?? []).join("\n");
  byId("evidence").value = JSON.stringify(evidence, null, 2);
}

function readEvidence() {
  const raw = byId("evidence").value;
  if (raw.length > 256000) throw new Error("證據 JSON 最多 256,000 字元。");
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new Error("請輸入有效的證據 JSON 物件。");
  }
}

async function readJson(file) {
  const response = await fetch(file, { cache:"no-store", signal:AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("網站上找不到這份版本資料。");
  return response.json();
}

function fact(label, text, style) {
  const dt = document.createElement("dt"), dd = document.createElement(style ?? "dd");
  dt.textContent = label;
  dd.textContent = text;
  if (style) {
    const description = document.createElement("dd");
    description.append(dd);
    return [dt, description];
  }
  return [dt, dd];
}

function render(target, evidence, source, notices = []) {
  const report = assessRelease(target, evidence);
  output = { source, evidence, ...report, notices };
  const { decision, deployment, ci, jobChecks = [] } = report;
  const verdict = byId("verdict"), runLink = byId("run-link");
  verdict.textContent = labels.decision[decision];
  verdict.dataset.ready = String(decision === "verified");
  byId("provenance").textContent = {
    sample:"來源 · 自製範例", supplied:"來源 · 手動輸入的證據",
    github:"來源 · 自填部署清單及 GitHub API", current_site:"來源 · 本站部署清單及 GitHub API",
  }[source];
  byId("facts").replaceChildren(
    ...fact("候選提交", report.target.commit, "code"),
    ...fact("部署提交", deployment.commit ?? "未提供", "code"),
    ...fact("部署狀態", labels.deployment[deployment.status]),
    ...fact("指定 CI", labels.ci[ci.status] + (ci.attempt ? " · 第 " + ci.attempt + " 次嘗試" : "")),
  );
  byId("job-checks").replaceChildren(...jobChecks.map(({ name, status }) =>
    Object.assign(document.createElement("li"), { textContent:name + " · " + labels.job[status] })));
  byId("job-results").hidden = !jobChecks.length;
  byId("notices").replaceChildren(...notices.map(value => Object.assign(document.createElement("li"), { textContent:value })));
  byId("notices").hidden = !notices.length;
  runLink.hidden = !ci.url || source === "sample";
  if (ci.url) runLink.href = ci.url;
  byId("result").hidden = false;
}

async function perform(status, callback) {
  if (busy) return;
  busy = true;
  const controls = [...form.elements];
  controls.forEach(element => { element.disabled = true; });
  byId("status").textContent = status;
  byId("error").hidden = true;
  byId("result").hidden = true;
  output = null;
  try {
    await callback();
    byId("status").textContent = "查核完成";
  } catch (error) {
    byId("status").textContent = "查核未完成";
    byId("error").textContent = error.message;
    byId("error").hidden = false;
  } finally {
    busy = false;
    controls.forEach(element => { element.disabled = false; });
  }
}

form.addEventListener("input", () => {
  byId("result").hidden = true;
  byId("error").hidden = true;
  byId("status").textContent = "輸入已變更，可重新查核。";
  output = null;
});
form.addEventListener("submit", event => {
  event.preventDefault();
  perform("正在核對輸入…", () => render(targetFromForm(), readEvidence(), "supplied"));
});
byId("fetch-github").onclick = () => perform("正在查詢 GitHub…", async () => {
  const target = releaseTarget(targetFromForm());
  const { artifact } = readEvidence();
  const { evidence, notices } = await collectRelease(target, artifact);
  writeInputs(target, evidence);
  render(target, evidence, "github", notices);
});
byId("current-site").onclick = () => perform("正在讀取本站版本與 GitHub…", async () => {
  const [artifact, commit] = await Promise.all([readJson("./release-manifest.json"), readBranchCommit(siteTarget)]);
  const target = { ...siteTarget, commit };
  const { evidence, notices } = await collectRelease(target, artifact);
  writeInputs(target, evidence);
  render(target, evidence, "current_site", notices);
});
const sample = () => perform("正在載入範例…", async () => {
  const samples = await readJson("./release-samples.json");
  const data = samples[byId("scenario").value];
  if (!data) throw new Error("找不到這個範例。");
  writeInputs(data.target, data.evidence);
  render(data.target, data.evidence, "sample");
});
byId("sample").onclick = sample;
byId("export").onclick = () => {
  if (!output) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(output, null, 2) + "\n"], { type:"application/json" }));
  const link = Object.assign(document.createElement("a"), { href:url, download:"release-check.json" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
};
sample();
