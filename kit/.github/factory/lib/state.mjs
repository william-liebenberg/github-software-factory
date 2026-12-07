// Job state: the job.json schema, the legal transitions, and the state branch on disk.
// Only `factory.mjs reconcile` (the router) writes job.json; other writers add their own files.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const STAGES = [
  "intake", "needs-info", "spec", "build", "gate", "review",
  "approve", "merging", "needs-human", "merged", "rejected",
];

// Stages whose work is running or queued in Actions; each holds one concurrency slot.
export const ACTIVE_STAGES = new Set(["intake", "spec", "build", "gate", "review", "approve", "merging"]);
// Stages that wait for a person.
export const WAITING_STAGES = new Set(["needs-info", "needs-human"]);
export const TERMINAL_STAGES = new Set(["merged", "rejected"]);

export const TRANSITIONS = {
  intake: ["spec", "needs-info", "needs-human", "rejected"],
  "needs-info": ["intake", "rejected"],
  spec: ["build", "needs-human", "rejected"],
  build: ["gate", "needs-human", "rejected", "merged"],
  gate: ["review", "build", "needs-human", "rejected", "merged"],
  review: ["approve", "build", "needs-human", "rejected", "merged"],
  approve: ["merging", "needs-human", "rejected", "merged"],
  merging: ["merged", "needs-human", "rejected"],
  "needs-human": ["intake", "spec", "build", "gate", "review", "approve", "merging", "merged", "rejected"],
  merged: [],
  // `/factory retry` on a rejected job starts it again.
  rejected: ["intake"],
};

export class IllegalTransitionError extends Error {
  constructor(from, to, issue) {
    super(`job #${issue}: illegal transition ${from} -> ${to}`);
    this.name = "IllegalTransitionError";
  }
}

export function newJob({ issue, title, now, config }) {
  return {
    issue,
    title: title ?? "",
    slug: null,
    stage: "intake",
    seq: 1,
    round: 0,
    budget_start: 1,
    max_rounds: config.max_rounds,
    risk: null,
    surfaces: [],
    reviewers: [],
    branch: null,
    pr: null,
    active_runs: [],
    blocked: null,
    reason: null,
    feedback_count: 0,
    comment_cursor: 0,
    status_comment_id: null,
    created_at: now,
    updated_at: now,
    history: [{ at: now, from: null, to: "intake" }],
  };
}

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

// Returns a new job in stage `to`. Every move bumps `seq`, so reports written for an
// earlier visit of a stage are never mistaken for reports of the current one.
export function advance(job, to, { now, reason = null, patch = {} } = {}) {
  if (!canTransition(job.stage, to)) throw new IllegalTransitionError(job.stage, to, job.issue);
  const entry = { at: now, from: job.stage, to };
  if (reason) entry.reason = reason;
  return {
    ...job,
    ...patch,
    stage: to,
    seq: job.seq + 1,
    active_runs: [],
    reason: reason ?? null,
    updated_at: now,
    history: [...job.history, entry],
  };
}

// The last round the current budget allows. `/factory feedback` starts a new budget.
export function lastRound(job) {
  return job.budget_start + job.max_rounds - 1;
}

export function hasRoundLeft(job) {
  return job.round + 1 <= lastRound(job);
}

// ---- State branch on disk -------------------------------------------------

export function jobDir(stateDir, issue) {
  return path.join(stateDir, "jobs", String(issue));
}

export function readJob(stateDir, issue) {
  const file = path.join(jobDir(stateDir, issue), "job.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeJob(stateDir, job) {
  writeStateFile(stateDir, `jobs/${job.issue}/job.json`, JSON.stringify(job, null, 2) + "\n");
}

export function listJobs(stateDir) {
  const root = path.join(stateDir, "jobs");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root)
    .filter((name) => /^\d+$/.test(name))
    .map((name) => readJob(stateDir, Number(name)))
    .filter(Boolean)
    .sort((a, b) => a.issue - b.issue);
}

// All text files of a job folder, keyed by their path relative to the folder.
export function readJobFiles(stateDir, issue) {
  const root = jobDir(stateDir, issue);
  const files = {};
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(root, full).split(path.sep).join("/")] = fs.readFileSync(full, "utf8");
    }
  };
  walk(root);
  return files;
}

export function writeStateFile(stateDir, relPath, content) {
  if (relPath.split("/").some((part) => part === ".." || part === "")) {
    throw new Error(`refusing state path ${relPath}`);
  }
  const file = path.join(stateDir, ...relPath.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const BOT_NAME = "github-actions[bot]";
const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";

export function git(stateDir, args, options = {}) {
  return execFileSync("git", ["-C", stateDir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

// Makes `dir` a fresh checkout of the state branch, for the deterministic workflows. The
// token goes into the clone's own config, so it never depends on how actions/checkout stored
// the credentials of the workspace. With `create`, a missing branch starts as an orphan.
// Returns whether the branch already existed.
export function checkoutState({ dir, url, branch, token = null, create = false, depth = 50, run = git }) {
  fs.mkdirSync(dir, { recursive: true });
  run(dir, ["init", "-q"]);
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
    run(dir, ["config", "http.extraheader", `AUTHORIZATION: basic ${basic}`]);
  }
  run(dir, ["remote", "add", "origin", url]);
  const exists = run(dir, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]).trim() !== "";
  if (exists) {
    run(dir, ["fetch", "-q", "--no-tags", `--depth=${depth}`, "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    run(dir, ["checkout", "-q", "-B", branch, `origin/${branch}`]);
  } else if (create) {
    run(dir, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
  } else {
    throw new Error(`the state branch ${branch} does not exist: run the Factory setup workflow`);
  }
  return exists;
}

// Commits every change under stateDir and pushes it. When the push is rejected because
// another writer pushed first, it rebases on the remote branch and tries again. Writers
// touch different files, so the rebase does not conflict.
export function commitAndPush(stateDir, message, { branch, attempts = 5, run = git } = {}) {
  run(stateDir, ["add", "-A"]);
  const staged = run(stateDir, ["diff", "--cached", "--name-only"]).trim();
  if (!staged) return false;
  run(stateDir, ["-c", `user.name=${BOT_NAME}`, "-c", `user.email=${BOT_EMAIL}`, "commit", "-q", "-m", message]);
  const target = branch ?? run(stateDir, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  for (let attempt = 1; ; attempt++) {
    try {
      run(stateDir, ["push", "-q", "origin", `HEAD:refs/heads/${target}`]);
      return true;
    } catch (error) {
      if (attempt >= attempts) throw error;
      run(stateDir, ["fetch", "-q", "origin", target]);
      run(stateDir, ["-c", `user.name=${BOT_NAME}`, "-c", `user.email=${BOT_EMAIL}`, "rebase", "-q", `origin/${target}`]);
    }
  }
}
