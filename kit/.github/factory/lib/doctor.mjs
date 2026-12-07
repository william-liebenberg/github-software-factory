// Checks that the factory is installed completely in a repository.
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.mjs";
import { labelsFor } from "./reconcile.mjs";

export const CHECKS_TEMPLATE_MARKER = "FACTORY_CHECKS_NOT_TAILORED";
const DETERMINISTIC = ["factory-router.yml", "factory-gate.yml", "factory-checks.yml", "factory-merge.yml", "factory-setup.yml"];
const SKILLS = ["factory-job-files", "factory-operator"];

// The remote actions a workflow uses without pinning them to a full commit SHA.
export function unpinnedActions(workflow) {
  const refs = [...workflow.matchAll(/^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)/gm)].map((match) => match[1]);
  return [...new Set(refs.filter((ref) => !ref.startsWith("./") && !ref.startsWith("docker://") && !/@[0-9a-f]{40}$/.test(ref)))];
}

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
    const lock = rel(".github", "workflows", `factory-${name}.lock.yml`);
    if (!fs.existsSync(lock)) fail(`factory-${name}.lock.yml is missing: run gh aw compile`);
    else {
      const unpinned = unpinnedActions(fs.readFileSync(lock, "utf8"));
      if (unpinned.length) fail(`factory-${name}.lock.yml uses ${unpinned.join(", ")} by tag, not by commit SHA: copy .github/aw/actions-lock.json from the kit and compile again`);
      else ok(`agentic workflow factory-${name}`);
    }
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

    const repository = await gh.getRepository();
    if (await gh.branchExists(config.base_branch)) ok(`base branch ${config.base_branch}`);
    else fail(`base_branch ${config.base_branch} does not exist: set it to the default branch, ${repository.default_branch}`);
    // Without administration access, GitHub may leave the merge settings out of the repository.
    const methods = repository.merge_methods;
    const allowed = Object.keys(methods).filter((method) => methods[method]);
    if (methods[config.merge_method] === true) ok(`merge method ${config.merge_method}`);
    else if (methods[config.merge_method] === false) {
      fail(`merge_method ${config.merge_method} is not allowed in this repository: set it to ${allowed.join(" or ")}, or allow it in Settings > General > Pull Requests`);
    } else warn(`could not read the merge methods this repository allows: make sure ${config.merge_method} is one (Settings > General > Pull Requests)`);
  }
  return results;
}
