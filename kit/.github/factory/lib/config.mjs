// Loads .github/factory/config.json and fills in defaults.
import fs from "node:fs";

export const DEFAULT_CONFIG = {
  label: "factory",
  concurrency: 2,
  max_rounds: 3,
  base_branch: "main",
  merge_method: "squash",
  state_branch: "factory-state",
  stage_timeout_minutes: 120,
  auto_merge: { low: true, medium: false, high: false },
  reviewers: {
    low: ["code-quick"],
    medium: ["code"],
    high: ["code"],
    "surface:ui": ["ux", "ui"],
    "surface:security": ["security"],
  },
  protected_paths: [".github/**"],
};

const MERGE_METHODS = ["merge", "squash", "rebase"];
const RISKS = ["low", "medium", "high"];

export function normalizeConfig(raw = {}) {
  const config = {
    ...DEFAULT_CONFIG,
    ...raw,
    auto_merge: { ...DEFAULT_CONFIG.auto_merge, ...(raw.auto_merge ?? {}) },
    reviewers: raw.reviewers ?? DEFAULT_CONFIG.reviewers,
  };
  const problems = [];
  if (!Number.isInteger(config.concurrency) || config.concurrency < 1) problems.push("concurrency must be an integer >= 1");
  if (!Number.isInteger(config.max_rounds) || config.max_rounds < 1) problems.push("max_rounds must be an integer >= 1");
  if (!MERGE_METHODS.includes(config.merge_method)) problems.push(`merge_method must be one of ${MERGE_METHODS.join(", ")}`);
  for (const risk of RISKS) {
    if (typeof config.auto_merge[risk] !== "boolean") problems.push(`auto_merge.${risk} must be true or false`);
    if (!Array.isArray(config.reviewers[risk]) || config.reviewers[risk].length === 0) {
      problems.push(`reviewers.${risk} must list at least one reviewer`);
    }
  }
  for (const [key, lenses] of Object.entries(config.reviewers)) {
    if (!Array.isArray(lenses) || lenses.some((lens) => !/^[a-z][a-z0-9-]*$/.test(lens))) {
      problems.push(`reviewers.${key} must be a list of reviewer names`);
    }
  }
  if (!Array.isArray(config.protected_paths)) problems.push("protected_paths must be a list of globs");
  if (problems.length) throw new Error(`invalid factory config: ${problems.join("; ")}`);
  return config;
}

export function loadConfig(file) {
  return normalizeConfig(JSON.parse(fs.readFileSync(file, "utf8")));
}
