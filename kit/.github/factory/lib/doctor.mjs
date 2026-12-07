// Checks that the factory is installed completely in a repository.
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.mjs";
import { labelsFor } from "./reconcile.mjs";

export const CHECKS_TEMPLATE_MARKER = "FACTORY_CHECKS_NOT_TAILORED";
const DETERMINISTIC = ["factory-router.yml", "factory-gate.yml", "factory-checks.yml", "factory-merge.yml", "factory-setup.yml"];
const SKILLS = ["factory-job-files", "factory-operator"];

export async function doctor({ repoRoot, configFile, gh = null }) {
  const results = [];
  const ok = (message) => results.push({ level: "ok", message });
  const warn = (message) => results.push({ level: "warn", message });
  const fail = (message) => results.push({ level: "FAIL", message });
  const rel = (...parts) => path.join(repoRoot, ...parts);
  const exists = (...parts) => fs.existsSync(rel(...parts));

  let config;
  try {
    config = loadConfig(configFile);
    ok(`config: ${path.relative(repoRoot, configFile)}`);
  } catch (error) {
    fail(`config: ${error.message}`);
    return results;
  }

  for (const file of DETERMINISTIC) {
    if (exists(".github", "workflows", file)) ok(`workflow ${file}`);
    else fail(`workflow ${file} is missing`);
  }
  const checks = rel(".github", "workflows", "factory-checks.yml");
  if (fs.existsSync(checks) && fs.readFileSync(checks, "utf8").includes(CHECKS_TEMPLATE_MARKER)) {
    fail("factory-checks.yml is still the template: replace its checks with this project's install, lint, test and build");
  }

  const lenses = new Set(Object.values(config.reviewers).flat());
  const agentic = ["intake", "spec", "build", "approve", ...[...lenses].map((lens) => `review-${lens}`)];
  if (exists(".github", "workflows", "shared", "factory-stage.md")) ok("shared import shared/factory-stage.md");
  else fail("shared/factory-stage.md is missing");
  for (const name of agentic) {
    const source = rel(".github", "workflows", `factory-${name}.md`);
    if (!fs.existsSync(source)) {
      fail(`agentic workflow factory-${name}.md is missing`);
      continue;
    }
    if (!exists(".github", "workflows", `factory-${name}.lock.yml`)) fail(`factory-${name}.lock.yml is missing: run gh aw compile`);
    else ok(`agentic workflow factory-${name}`);
    const agent = /^\s+agent:\s*["']?([\w.-]+)/m.exec(fs.readFileSync(source, "utf8"))?.[1];
    if (agent && !exists(".github", "agents", `${agent}.agent.md`)) fail(`agent ${agent}.agent.md (used by factory-${name}) is missing`);
  }
  for (const skill of SKILLS) {
    if (exists(".github", "skills", skill, "SKILL.md")) ok(`skill ${skill}`);
    else fail(`skill ${skill} is missing`);
  }
  const agentsMd = rel("AGENTS.md");
  if (!fs.existsSync(agentsMd) || !/^##+ Software factory/m.test(fs.readFileSync(agentsMd, "utf8"))) {
    warn('AGENTS.md has no "Software factory" section');
  }

  if (gh) {
    const names = new Set(await gh.labelNames());
    for (const label of Object.values(labelsFor(config))) {
      if (names.has(label)) ok(`label ${label}`);
      else fail(`label ${label} is missing: run the Factory setup workflow`);
    }
    if (await gh.branchExists(config.state_branch)) ok(`state branch ${config.state_branch}`);
    else fail(`state branch ${config.state_branch} is missing: run the Factory setup workflow`);
  }
  return results;
}
