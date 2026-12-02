import { browserReport, changedPaths, explainProject } from "./browser-plan.js";

const $ = id => document.getElementById(id);
const form = $("planner");
const [manifest, paths, receipt] = ["manifest", "paths", "receipt"].map($);
const kind = { build: "建置", test: "測試" };
const sampleData = fetch("./samples.json").then(response => {
  if (!response.ok) throw new Error("無法讀取範例，仍可輸入自己的資料。");
  return response.json();
});
let attempt = 0;
let current = null;

function text(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function metric(label, count) {
  const item = document.createElement("div");
  item.append(text("dt", label), text("dd", count));
  return item;
}

function finding(issue) {
  const reason = {
    missing: "缺少回報",
    unsuccessful: "執行未成功",
    prerequisite_incomplete: "前置階段 " + issue.prerequisite_stage + " 尚未完成",
    started_too_early: "過早啟動，最早可於 " + issue.earliest_start_ms + " ms 開始",
  };
  return kind[issue.kind] + " " + issue.project + " · " + reason[issue.code];
}


function projectButton(project, type) {
  const button = text("button", project);
  button.type = "button";
  button.setAttribute("aria-label", "查看 " + kind[type] + " " + project + " 的原因");
  button.addEventListener("click", () => {
    inspectProject(project);
    $("inspect-project").focus();
  });
  return button;
}

function inspectProject(project) {
  if (!current) return;
  $("inspect-project").value = project;
  const details = $("project-details");
  details.hidden = !project;
  current.why = undefined;
  if (!project) return;
  const { report, data, inputs } = current;
  const explanation = explainProject(data, inputs, project);
  current.why = explanation;
  const entry = report.buildPlan.buildOnly.find(item => item.project === project);
  $("project-outcome").textContent = explanation.selected ? "建置並測試" : entry ? "僅建置" : "本次略過";
  const reasons = [];
  if (explanation.fullReasons.includes("unowned_paths")) {
    reasons.push(text("li", "全量驗證 · 無法歸屬的路徑 " + report.unowned.join("、")));
  }
  for (const cause of explanation.causes) {
    const reason = text("li", cause.chain.length === 1 ? "直接變更 · " + cause.chain[0] : "相依路徑 · " + cause.chain.join(" → "));
    const files = document.createElement("ul");
    files.append(...cause.files.map(file => text("li", file)));
    reason.append(files);
    reasons.push(reason);
  }
  if (entry) reasons.push(text("li", "直接使用建置產物 · " + entry.requiredBy.join("、")));
  if (!reasons.length) reasons.push(text("li", inputs.length ? "本次變更影響其他專案。" : "這次沒有變更路徑。"));
  $("project-reasons").replaceChildren(...reasons);
}

function show(report, documents) {
  const builds = report.buildPlan.stages.flat().length;
  $("counts").replaceChildren(metric("需建置", builds), metric("需測試", report.selected), metric("專案總數", report.total));
  $("mode").textContent = report.unowned.length
    ? "全量驗證 · 無法歸屬的路徑 " + report.unowned.join("、")
    : report.selected ? "依變更範圍與專案相依規劃" : "無變更路徑，無需建置或測試";
  $("stages").replaceChildren(...report.runPlan.stages.map(step => {
    const row = document.createElement("li");
    const projects = document.createElement("div");
    projects.className = "stage-projects";
    projects.append(...step.projects.map(project => projectButton(project, step.kind)));
    row.append(text("strong", kind[step.kind]), projects);
    return row;
  }));
  const options = documents.projects.map(project => project.name).sort().map(name => new Option(name, name));
  $("inspect-project").replaceChildren(new Option("選擇專案", ""), ...options);
  $("project-details").hidden = true;
  $("fingerprint").textContent = report.runPlan.id;
  const check = report.runCheck;
  $("receipt-result").hidden = !check;
  if (check) {
    $("verdict").textContent = check.ready ? "回報通過" : "回報未通過";
    $("verdict").dataset.ready = String(check.ready);
    $("issues").replaceChildren(...check.issues.map(issue => text("li", finding(issue))));
  }
  $("results").hidden = false;
}

function reset(message) {
  current = null;
  $("results").hidden = true;
  $("error").hidden = true;
  $("status").textContent = message;
  return ++attempt;
}

function fail(error, token) {
  if (token !== attempt) return;
  $("status").textContent = "無法產生結果";
  $("error").textContent = error.message === "Execution receipt does not match this plan"
    ? "這份完工回報的計畫識別碼與目前輸入不符。"
    : error.message;
  $("error").hidden = false;
}

function parse(field, label) {
  try {
    return JSON.parse(field.value);
  } catch {
    throw new Error(label + " 的 JSON 格式有誤。");
  }
}

async function calculate() {
  const token = reset("計算中…");
  try {
    const data = parse(manifest, "專案清單");
    const inputs = changedPaths(paths.value);
    const criteria = receipt.value.trim() ? parse(receipt, "完工回報") : undefined;
    const report = await browserReport(data, inputs, criteria);
    if (token !== attempt) return;
    show(report, data);
    current = { report, data, inputs };
    $("status").textContent = "已完成計算";
  } catch (error) {
    fail(error, token);
  }
}

async function loadSample() {
  const token = reset("載入範例中…");
  const key = $("scenario").value;
  try {
    const sample = await sampleData;
    if (token !== attempt) return;
    manifest.value = JSON.stringify(sample.manifest, null, 2);
    paths.value = (sample.pathCases?.[key] ?? sample.paths).join("\n");
    receipt.value = sample.receipts[key] ? JSON.stringify(sample.receipts[key], null, 2) : "";
    await calculate();
  } catch (error) {
    fail(error, token);
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  calculate();
});
for (const input of [manifest, paths, receipt]) {
  input.addEventListener("input", () => reset("輸入已變更，請重算計畫。"));
}
$("load-sample").addEventListener("click", loadSample);
$("inspect-project").addEventListener("change", event => inspectProject(event.currentTarget.value));
$("download").addEventListener("click", () => {
  if (!current) return;
  const data = JSON.stringify({ ...current.report, why: current.why }, null, 2) + "\n";
  const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "ci-impact-" + current.report.runPlan.id.slice(0, 12) + ".json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
});
loadSample();
