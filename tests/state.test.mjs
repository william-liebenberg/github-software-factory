import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  STAGES, TRANSITIONS, IllegalTransitionError, advance, canTransition, checkoutState, commitAndPush,
  hasRoundLeft, lastRound, listJobs, readJob, readJobFiles, writeJob, writeStateFile,
} from "../kit/.github/factory/lib/state.mjs";
import { NOW, job, sh, stateRepo, tempDir } from "./helpers.mjs";

test("the transition table only names known stages", () => {
  assert.deepEqual(Object.keys(TRANSITIONS).sort(), [...STAGES].sort());
  for (const targets of Object.values(TRANSITIONS)) {
    for (const to of targets) assert.ok(STAGES.includes(to), to);
  }
});

test("every move outside the table is refused", () => {
  let refused = 0;
  for (const from of STAGES) {
    for (const to of STAGES) {
      const j = job({ stage: from });
      if (TRANSITIONS[from].includes(to)) {
        assert.equal(advance(j, to, { now: NOW }).stage, to);
      } else {
        assert.equal(canTransition(from, to), false);
        assert.throws(() => advance(j, to, { now: NOW }), IllegalTransitionError);
        refused++;
      }
    }
  }
  assert.ok(refused > 80);
});

test("merged is final and a stage never moves to itself", () => {
  assert.deepEqual(TRANSITIONS.merged, []);
  for (const stage of STAGES) assert.equal(canTransition(stage, stage), false);
});

test("advance bumps seq, clears runs and appends history", () => {
  const j = job({ active_runs: [{ workflow: "x", run_id: 1 }] });
  const next = advance(j, "spec", { now: NOW, reason: "ok", patch: { risk: "low" } });
  assert.equal(next.seq, j.seq + 1);
  assert.deepEqual(next.active_runs, []);
  assert.equal(next.risk, "low");
  assert.deepEqual(next.history.at(-1), { at: NOW, from: "intake", to: "spec", reason: "ok" });
  assert.equal(j.stage, "intake", "the input job is not changed");
});

test("rounds stay within the budget, and a new budget starts after feedback", () => {
  const j = job({ round: 1, budget_start: 1, max_rounds: 3 });
  assert.equal(lastRound(j), 3);
  assert.equal(hasRoundLeft(j), true);
  assert.equal(hasRoundLeft({ ...j, round: 3 }), false);
  assert.equal(hasRoundLeft({ ...j, round: 4, budget_start: 4 }), true);
  assert.equal(lastRound({ ...j, round: 4, budget_start: 4 }), 6);
});

test("jobs are written to and read from the state folder", () => {
  const dir = tempDir();
  writeJob(dir, job({ issue: 7 }));
  writeJob(dir, job({ issue: 3 }));
  writeStateFile(dir, "jobs/7/round-1/build.md", "BUILT\n");
  assert.equal(readJob(dir, 7).issue, 7);
  assert.equal(readJob(dir, 99), null);
  assert.deepEqual(listJobs(dir).map((j) => j.issue), [3, 7]);
  assert.deepEqual(Object.keys(readJobFiles(dir, 7)).sort(), ["job.json", "round-1/build.md"]);
  assert.throws(() => writeStateFile(dir, "jobs/../../x", "x"));
});

test("commitAndPush rebases on a concurrent writer and retries", () => {
  const repo = stateRepo();
  const a = repo.clone("a");
  const b = repo.clone("b");
  writeStateFile(a, "jobs/1/intake.md", "ACCEPT\n");
  writeStateFile(b, "jobs/2/intake.md", "REJECT\n");
  assert.equal(commitAndPush(a, "a", { branch: repo.branch }), true);
  assert.equal(commitAndPush(b, "b", { branch: repo.branch }), true);
  const check = repo.clone("check");
  assert.ok(fs.existsSync(path.join(check, "jobs/1/intake.md")));
  assert.ok(fs.existsSync(path.join(check, "jobs/2/intake.md")));
  assert.equal(sh(check, "log", "--format=%an", "-1").trim(), "github-actions[bot]");
  assert.equal(commitAndPush(check, "nothing", { branch: repo.branch }), false, "nothing to commit");
});

test("checkoutState clones the state branch, or starts it as an orphan with create", () => {
  const repo = stateRepo();
  const existing = path.join(repo.root, "existing");
  assert.equal(checkoutState({ dir: existing, url: repo.remote, branch: repo.branch }), true);
  assert.ok(fs.existsSync(path.join(existing, "README.md")));
  writeStateFile(existing, "jobs/1/intake.md", "ACCEPT\n");
  assert.equal(commitAndPush(existing, "x", { branch: repo.branch }), true);

  const missing = path.join(repo.root, "missing");
  assert.throws(() => checkoutState({ dir: missing, url: repo.remote, branch: "other-state" }), /Factory setup/);
  const created = path.join(repo.root, "created");
  assert.equal(checkoutState({ dir: created, url: repo.remote, branch: "other-state", create: true }), false);
  writeStateFile(created, "BOARD.md", "# Board\n");
  assert.equal(commitAndPush(created, "init", { branch: "other-state" }), true);
  assert.equal(sh(created, "rev-list", "--count", "HEAD").trim(), "1", "the new branch has no parent");
  assert.match(sh(repo.remote, "branch", "--list", "other-state"), /other-state/);
});

test("checkoutState keeps the token in the clone's own config", () => {
  const calls = [];
  const run = (_dir, args) => {
    calls.push(args);
    return args[0] === "ls-remote" ? "abc\trefs/heads/s\n" : "";
  };
  checkoutState({ dir: tempDir(), url: "https://github.com/acme/app.git", branch: "s", token: "t0k", run });
  const header = calls.find((args) => args[0] === "config");
  assert.deepEqual(header.slice(0, 2), ["config", "http.extraheader"]);
  assert.equal(header[2], `AUTHORIZATION: basic ${Buffer.from("x-access-token:t0k").toString("base64")}`);
  assert.ok(calls.some((args) => args[0] === "checkout" && args.includes("origin/s")));
});

test("commitAndPush gives up after the last attempt", () => {
  const calls = [];
  const run = (_dir, args) => {
    calls.push(args[0] === "-c" ? args[4] : args[0]);
    if (args[0] === "diff") return "file\n";
    if (args[0] === "push") throw new Error("rejected");
    return "";
  };
  assert.throws(() => commitAndPush("x", "m", { branch: "s", attempts: 3, run }), /rejected/);
  assert.equal(calls.filter((c) => c === "push").length, 3);
  assert.equal(calls.filter((c) => c === "rebase").length, 2);
});
