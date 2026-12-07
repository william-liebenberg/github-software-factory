#!/usr/bin/env node
// The factory's deterministic CLI. Run with Node 20 or later; no dependencies.
//
//   reconcile  --state-dir D [--dry-run]                   one router tick
//   record     --state-dir D --kind K --issue N [--round R] [--lens L]
//              (--agent-output F | --file F | --verdict V --summary-file F)
//              [--log F] [--run-id ID] [--workflow W] [--dry-run]
//   board      --state-dir D                                 rewrite BOARD.md
//   checkout-state --state-dir D [--create]                  clone the state branch into D
//   init-state --state-dir D                                 first files of the state branch
//   protected  --base REF [--head REF]                       files under protected_paths that merging changes
//   doctor     [--remote]                                    check the installation
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig } from "../lib/config.mjs";
import { checkoutState, commitAndPush, listJobs, writeStateFile } from "../lib/state.mjs";
import { contentFromAgentOutput, recordReport, RecordError } from "../lib/record.mjs";
import { linksFor, renderBoard } from "../lib/board.mjs";
import { createGitHub } from "../lib/github.mjs";
import { runRouter } from "../lib/router.mjs";
import { protectedFiles } from "../lib/glob.mjs";
import { doctor } from "../lib/doctor.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");

const OPTIONS = {
  "state-dir": { type: "string" },
  config: { type: "string", default: path.join(here, "..", "config.json") },
  "dry-run": { type: "boolean", default: false },
  kind: { type: "string" },
  issue: { type: "string" },
  round: { type: "string" },
  lens: { type: "string" },
  "agent-output": { type: "string" },
  file: { type: "string" },
  verdict: { type: "string" },
  "summary-file": { type: "string" },
  log: { type: "string" },
  "run-id": { type: "string" },
  workflow: { type: "string" },
  base: { type: "string" },
  head: { type: "string", default: "HEAD" },
  remote: { type: "boolean", default: false },
  create: { type: "boolean", default: false },
};

function need(values, name) {
  if (!values[name]) throw new UsageError(`--${name} is required`);
  return values[name];
}

class UsageError extends Error {}

function github() {
  return createGitHub({
    token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
    repo: process.env.GITHUB_REPOSITORY,
    apiUrl: process.env.GITHUB_API_URL || "https://api.github.com",
  });
}

const serverUrl = () => process.env.GITHUB_SERVER_URL || "https://github.com";

// The issue or PR number of the event that started this run, if any.
function eventIssue() {
  try {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    return event.issue?.number ?? null;
  } catch {
    return null;
  }
}

function readContent(values) {
  if (values["agent-output"]) {
    const { content, count } = contentFromAgentOutput(fs.readFileSync(values["agent-output"], "utf8"));
    if (count > 1) console.warn(`warning: ${count} factory_report items; recording the last one`);
    return content;
  }
  if (values.file) return fs.readFileSync(values.file, "utf8");
  if (values.verdict) return `${values.verdict}\n\n## Summary\n\n${fs.readFileSync(need(values, "summary-file"), "utf8").trim()}\n`;
  throw new UsageError("give --agent-output, --file, or --verdict with --summary-file");
}

const commands = {
  async reconcile(values, config) {
    const stateDir = need(values, "state-dir");
    const { plan, errors } = await runRouter({
      gh: github(), stateDir, config, serverUrl: serverUrl(), eventIssue: eventIssue(), dryRun: values["dry-run"],
    });
    if (values["dry-run"]) console.log(JSON.stringify({ effects: plan.effects, writes: plan.writes.map((w) => w.path) }, null, 2));
    for (const error of errors) console.error(`error: ${error}`);
    return errors.length ? 1 : 0;
  },

  async record(values, config) {
    const stateDir = need(values, "state-dir");
    const kind = need(values, "kind");
    const issue = Number(need(values, "issue"));
    const content = readContent(values);
    const log = values.log && fs.existsSync(values.log) ? fs.readFileSync(values.log, "utf8") : undefined;
    const result = recordReport({
      stateDir, kind, issue, round: values.round, lens: values.lens, content, log,
      runId: values["run-id"], workflow: values.workflow, now: new Date().toISOString(),
    });
    if (result.skipped) {
      console.log(`::notice::report not recorded: ${result.skipped}`);
      return 0;
    }
    console.log(`recorded ${result.path} (${result.verdict})`);
    if (values["dry-run"]) return 0;
    commitAndPush(stateDir, `${kind}: #${issue} ${result.verdict}`, { branch: config.state_branch });
    return 0;
  },

  async board(values, config) {
    const stateDir = need(values, "state-dir");
    const links = linksFor({ serverUrl: serverUrl(), repo: process.env.GITHUB_REPOSITORY ?? "owner/repo" });
    writeStateFile(stateDir, "BOARD.md", renderBoard(listJobs(stateDir), { links }));
    if (!values["dry-run"]) commitAndPush(stateDir, "board", { branch: config.state_branch });
    return 0;
  },

  async "checkout-state"(values, config) {
    const stateDir = need(values, "state-dir");
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new UsageError("GITHUB_REPOSITORY is not set");
    const existed = checkoutState({
      dir: stateDir,
      url: `${serverUrl().replace(/\/$/, "")}/${repo}.git`,
      branch: config.state_branch,
      token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null,
      create: values.create,
    });
    console.log(`${existed ? "checked out" : "started"} ${config.state_branch} in ${stateDir}`);
    return 0;
  },

  async "init-state"(values, config) {
    const stateDir = need(values, "state-dir");
    const links = linksFor({ serverUrl: serverUrl(), repo: process.env.GITHUB_REPOSITORY ?? "owner/repo" });
    writeStateFile(stateDir, "README.md", [
      "# Factory state",
      "",
      "This branch holds the state of the software factory. Do not edit it by hand:",
      "the router (`factory.mjs reconcile`) is the only writer of each `jobs/<issue>/job.json`,",
      "and each stage adds its own report files. See BOARD.md for the current jobs.",
      "",
    ].join("\n"));
    writeStateFile(stateDir, "BOARD.md", renderBoard(listJobs(stateDir), { links }));
    if (!values["dry-run"]) commitAndPush(stateDir, "factory state: initialize", { branch: config.state_branch });
    return 0;
  },

  async protected(values, config) {
    const base = need(values, "base");
    const names = (...range) => execFileSync("git", ["diff", "--name-only", "--no-renames", ...range], { encoding: "utf8" })
      .split("\n").map((line) => line.trim()).filter(Boolean);
    // Changed by the branch and still different from the base: a file the branch set to the
    // base's newer content changes nothing when merged.
    const differs = new Set(names(base, values.head));
    const changed = names(`${base}...${values.head}`).filter((file) => differs.has(file));
    for (const file of protectedFiles(changed, config.protected_paths)) console.log(file);
    return 0;
  },

  async doctor(values) {
    const results = await doctor({ repoRoot, configFile: values.config, gh: values.remote ? github() : null });
    for (const result of results) console.log(`${result.level.padEnd(4)} ${result.message}`);
    return results.some((result) => result.level === "FAIL") ? 1 : 0;
  },
};

async function main(argv) {
  const [name, ...rest] = argv;
  const command = commands[name];
  if (!command) {
    console.error(`usage: factory.mjs <${Object.keys(commands).join("|")}> [options]`);
    return 2;
  }
  const { values } = parseArgs({ args: rest, options: OPTIONS, strict: true });
  const config = name === "doctor" ? null : loadConfig(values.config);
  return command(values, config);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    if (error instanceof RecordError || error instanceof UsageError) console.error(`error: ${error.message}`);
    else console.error(error);
    process.exit(1);
  },
);
