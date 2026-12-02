import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const here = new URL("../", import.meta.url);
const output = new URL("dist/", here);
const entries = ["web/index.html", "web/style.css", "web/workbench.js", "browser-plan.js", "planner.js", "run-result.js", "web/release.html", "web/release.js", "release-check.js", "release-github.js", "examples/release-samples.json"];
await mkdir(output, { recursive: true });
for (const file of entries) {
  await copyFile(new URL(file, here), new URL(file.split("/").at(-1), output));
}
const fromRepo = async path => JSON.parse(await readFile(new URL(path, here), "utf8"));
const manifest = await fromRepo("examples/projects.json");
const [{ cases }] = await fromRepo("examples/run-check-demo.json");
await writeFile(new URL("samples.json", output), JSON.stringify({
  manifest, paths: ["apps/web/button.ts"],
  pathCases: { shared: ["packages/contracts/schema.json"], unowned: ["package-lock.json"] },
  receipts: Object.fromEntries(cases.map(({ scenario, receipt }) => [scenario, receipt])),
}) + "\n");
