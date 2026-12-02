import { readFile } from "node:fs/promises";
import { assessRelease } from "./release-check.js";
import { collectRelease } from "./release-github.js";

const [targetPath, evidencePath, mode] = process.argv.slice(2);
const load = async path => JSON.parse(await readFile(path, "utf8"));
try {
  if (!targetPath || !evidencePath || (mode && mode !== "--github") || process.argv.length > 5) {
    throw new Error("Usage: node release-cli.js target.json evidence.json [--github]");
  }
  const [target, local] = await Promise.all([load(targetPath), load(evidencePath)]);
  const collected = mode ? await collectRelease(target, local.artifact) : { evidence: local, notices: [] };
  const report = assessRelease(target, collected.evidence);
  console.log(JSON.stringify({ ...report, notices: collected.notices }, null, 2));
  process.exitCode = report.decision === "verified" ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
