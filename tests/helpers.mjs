// Shared test helpers: config, a fake GitHub client, and temporary git repositories.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { normalizeConfig } from "../kit/.github/factory/lib/config.mjs";
import { newJob } from "../kit/.github/factory/lib/state.mjs";

export const LIB = "../kit/.github/factory/lib";
export const NOW = "2026-12-07T10:00:00.000Z";

export function config(overrides = {}) {
  return normalizeConfig(overrides);
}

export function later(minutes, from = NOW) {
  return new Date(new Date(from).getTime() + minutes * 60_000).toISOString();
}

export function job(fields = {}) {
  return { ...newJob({ issue: fields.issue ?? 12, title: "Add dark mode", now: NOW, config: config() }), ...fields };
}

export function tempDir(prefix = "factory-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function sh(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// A bare "remote" with an orphan state branch, and a clone of it checked out on that branch.
export function stateRepo(branch = "factory-state") {
  const root = tempDir();
  const remote = path.join(root, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  const seed = path.join(root, "seed");
  execFileSync("git", ["init", "-q", "-b", branch, seed]);
  fs.writeFileSync(path.join(seed, "README.md"), "state\n");
  sh(seed, "add", "-A");
  sh(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  sh(seed, "remote", "add", "origin", remote);
  sh(seed, "push", "-q", "origin", branch);
  const clone = (name) => {
    const dir = path.join(root, name);
    execFileSync("git", ["clone", "-q", "-b", branch, remote, dir]);
    return dir;
  };
  return { root, remote, clone, branch };
}

// An in-memory GitHub with just the calls the factory makes.
export function fakeGitHub({
  repo = "acme/app", issues = [], comments = [], pulls = [], runs = {}, permissions = {}, labels = [], branches = [],
  repository = { default_branch: "main", merge_methods: { merge: true, squash: true, rebase: true } },
} = {}) {
  const calls = [];
  let nextId = 1000;
  let nextRun = 5000;
  const state = { issues, comments, pulls, runs, permissions, labels, branches, repository };
  const findIssue = (n) => state.issues.find((issue) => issue.number === n);
  return {
    repo,
    calls,
    state,
    async listOpenIssues(label) {
      return state.issues.filter((i) => i.state === "open" && i.labels.includes(label)).map((i) => ({ ...i, labels: [...i.labels] }));
    },
    async getIssue(n) {
      const issue = findIssue(n);
      return issue ? { ...issue, labels: [...issue.labels] } : null;
    },
    async listComments(n) {
      return state.comments.filter((c) => c.number === n).map((c) => ({ is_bot: false, ...c }));
    },
    async permission(user) {
      return state.permissions[user] ?? "none";
    },
    async getPullRequest(n) {
      return state.pulls.find((pr) => pr.number === n) ?? null;
    },
    async findPullRequest(branch) {
      return state.pulls.find((pr) => pr.head_ref === branch) ?? null;
    },
    async createComment(number, body) {
      calls.push({ type: "createComment", number, body });
      const id = nextId++;
      state.comments.push({ id, number, user: "github-actions[bot]", is_bot: true, body, created_at: NOW });
      return id;
    },
    async updateComment(id, body) {
      calls.push({ type: "updateComment", id, body });
      const comment = state.comments.find((c) => c.id === id);
      if (!comment) return false;
      comment.body = body;
      return true;
    },
    async addLabels(number, add) {
      if (!add.length) return;
      calls.push({ type: "addLabels", number, labels: add });
      const issue = findIssue(number);
      if (issue) issue.labels = [...new Set([...issue.labels, ...add])];
    },
    async removeLabel(number, label) {
      calls.push({ type: "removeLabel", number, label });
      const issue = findIssue(number);
      if (issue) issue.labels = issue.labels.filter((l) => l !== label);
    },
    async closeIssue(number) {
      calls.push({ type: "closeIssue", number });
      findIssue(number).state = "closed";
    },
    async closePullRequest(number) {
      calls.push({ type: "closePullRequest", number });
      state.pulls.find((pr) => pr.number === number).state = "closed";
    },
    async markReady(number) {
      calls.push({ type: "markReady", number });
      state.pulls.find((pr) => pr.number === number).draft = false;
    },
    async dispatch(workflow, ref, inputs) {
      calls.push({ type: "dispatch", workflow, ref, inputs });
      const id = nextRun++;
      state.runs[id] = { status: "queued", conclusion: null, updated_at: NOW };
      return id;
    },
    async getRun(id) {
      return state.runs[id] ?? null;
    },
    async labelNames() {
      return state.labels;
    },
    async branchExists(branch) {
      return state.branches.includes(branch);
    },
    async getRepository() {
      return state.repository;
    },
  };
}
