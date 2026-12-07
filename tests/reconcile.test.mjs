import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcile, MAX_ATTEMPTS } from "../kit/.github/factory/lib/reconcile.mjs";
import { config, job, later, NOW } from "./helpers.mjs";

const BRANCH = "factory/12-add-dark-mode";
const openIssue = (number, fields = {}) => ({
  number, title: "Add dark mode", body: "Please add a dark mode.", user: "ann", state: "open", labels: ["factory"], pull_request: false, ...fields,
});
const data = (number, fields = {}) => ({ issue: openIssue(number), pr: null, comments: [], runs: {}, files: {}, ...fields });
const pr = (fields = {}) => ({ number: 34, state: "open", draft: true, merged: false, head_ref: BRANCH, ...fields });
const recorded = (text, seq) => `${text}\n\n<!-- factory-record seq=${seq} run=1 workflow=test at=${NOW} -->\n`;
const comment = (id, user, body, fields = {}) => ({
  id, number: 12, user, body, is_bot: false, created_at: later(id / 10), permission: user === "ann" ? "read" : "write", ...fields,
});

function tick({ jobs = [], issues, data: perIssue = {}, now = later(1), cfg = config() }) {
  const all = issues ?? jobs.map((j) => openIssue(j.issue));
  const filled = Object.fromEntries(jobs.map((j) => [j.issue, data(j.issue)]));
  return reconcile({ now, config: cfg, jobs, issues: all, data: { ...filled, ...perIssue } });
}
const only = (plan, type) => plan.effects.filter((effect) => effect.type === type);
const dispatched = (plan) => only(plan, "dispatch").map((effect) => effect.workflow);
const running = (fields) => ({ workflow: "x", run_id: 7, dispatched_at: NOW, attempt: 1, ...fields });

const accept = "ACCEPT\nRisk: medium\nSurfaces: ui, api\nSlug: add-dark-mode\n\n## Summary\n\nAdd a dark theme toggle.";

test("new labeled issues start at intake within the concurrency slots", () => {
  const busy = job({ issue: 1, stage: "build", round: 1 });
  const plan = tick({
    cfg: config({ concurrency: 3 }),
    jobs: [busy],
    issues: [openIssue(1), openIssue(9), openIssue(4), openIssue(7)],
    data: { 4: data(4), 7: data(7), 9: data(9), 1: data(1, { runs: { 7: { status: "in_progress" } } }) },
  });
  assert.deepEqual(plan.jobs.map((j) => `${j.issue}:${j.stage}`), ["1:build", "4:intake", "7:intake"]);
  assert.deepEqual(only(plan, "dispatch").map((e) => e.inputs), [
    { issue: "4", round: "0", ref: "main" }, { issue: "7", round: "0", ref: "main" },
  ]);
  // Job 1 had no issue.md yet, so it gets one too.
  assert.deepEqual(plan.writes.map((w) => w.path), ["jobs/1/issue.md", "jobs/4/issue.md", "jobs/7/issue.md"]);
  assert.deepEqual(only(plan, "status").map((e) => e.number), [4, 7]);
});

test("intake ACCEPT sets risk, reviewers and branch, comments, and starts the spec", () => {
  const plan = tick({ jobs: [job()], data: { 12: data(12, { files: { "intake.md": recorded(accept, 1) } }) } });
  const next = plan.jobs[0];
  assert.equal(next.stage, "spec");
  assert.equal(next.seq, 2);
  assert.equal(next.risk, "medium");
  assert.deepEqual(next.surfaces, ["ui", "api"]);
  assert.deepEqual(next.reviewers, ["code", "ux", "ui"]);
  assert.equal(next.branch, BRANCH);
  assert.match(only(plan, "comment")[0].body, /accepted.*risk: medium, surfaces: ui, api/s);
  assert.deepEqual(dispatched(plan), ["factory-spec.lock.yml"]);
});

test("intake NEEDS-INFO waits for the author; the reply resumes intake, even after waiting for a slot", () => {
  const asked = tick({ jobs: [job()], data: { 12: data(12, { files: { "intake.md": recorded("NEEDS-INFO\n\n## Summary\n\nWhich app?", 1) } }) } });
  const waiting = asked.jobs[0];
  assert.equal(waiting.stage, "needs-info");
  assert.deepEqual(only(asked, "labels")[0], { issue: 12, type: "labels", number: 12, add: ["factory:needs-info"], remove: [] });
  assert.match(only(asked, "comment")[0].body, /more information needed/);

  const reply = comment(50, "ann", "The web app.", { created_at: later(5) });
  const busy = job({ issue: 1, stage: "build", round: 1, active_runs: [running({ workflow: "factory-build.lock.yml" })] });
  const full = tick({
    cfg: config({ concurrency: 1 }), now: later(6), jobs: [busy, waiting],
    data: { 12: data(12, { comments: [reply] }), 1: data(1, { runs: { 7: { status: "in_progress" } } }) },
  });
  assert.equal(full.jobs[1].stage, "needs-info");
  assert.equal(full.jobs[1].comment_cursor, 50);

  const free = tick({ cfg: config({ concurrency: 1 }), now: later(30), jobs: [full.jobs[1]], data: { 12: data(12, { comments: [reply] }) } });
  assert.equal(free.jobs[0].stage, "intake");
  assert.deepEqual(only(free, "labels")[0].remove, ["factory:needs-info"]);
  assert.deepEqual(dispatched(free), ["factory-intake.lock.yml"]);
});

test("a comment by someone else, or a command by the author, does not resume a needs-info job", () => {
  const waiting = job({ stage: "needs-info", history: [{ at: NOW, from: "intake", to: "needs-info" }] });
  const plan = tick({ jobs: [waiting], data: { 12: data(12, { comments: [comment(20, "bob", "+1"), comment(21, "ann", "/factory status")] }) } });
  assert.equal(plan.jobs[0].stage, "needs-info");
});

test("intake REJECT closes the job and removes the factory label", () => {
  const plan = tick({ jobs: [job()], data: { 12: data(12, { files: { "intake.md": recorded("REJECT\n\n## Summary\n\nOut of scope.", 1) } }) } });
  assert.equal(plan.jobs[0].stage, "rejected");
  assert.ok(only(plan, "labels")[0].remove.includes("factory"));
  assert.match(only(plan, "comment")[0].body, /not taken/);
});

test("spec READY starts build round 1 from the base branch", () => {
  const plan = tick({ jobs: [job({ stage: "spec", seq: 2, branch: BRANCH })], data: { 12: data(12, { files: { "spec.md": recorded("READY\n\n## Summary\n\nok", 2) } }) } });
  assert.equal(plan.jobs[0].stage, "build");
  assert.equal(plan.jobs[0].round, 1);
  assert.deepEqual(only(plan, "dispatch")[0].inputs, { issue: "12", round: "1", ref: "main" });
});

test("build BUILT needs an open pull request; the gate runs on its branch", () => {
  const building = job({ stage: "build", seq: 3, round: 1, branch: BRANCH });
  const files = { "round-1/build.md": recorded("BUILT\n\n## Summary\n\nDone.", 3) };
  const plan = tick({ jobs: [building], data: { 12: data(12, { files, pr: pr() }) } });
  assert.equal(plan.jobs[0].stage, "gate");
  assert.equal(plan.jobs[0].pr, 34);
  assert.deepEqual(only(plan, "dispatch")[0], {
    issue: 12, type: "dispatch", workflow: "factory-gate.yml", lens: null, inputs: { issue: "12", round: "1", ref: BRANCH },
  });

  const noPr = tick({ jobs: [building], data: { 12: data(12, { files }) } });
  assert.equal(noPr.jobs[0].stage, "needs-human");
  assert.match(noPr.jobs[0].reason, /no open pull request/);
});

test("gate FAIL starts another round, and goes to a person when no round is left", () => {
  const gate = (round) => job({ stage: "gate", seq: 4, round, branch: BRANCH, pr: 34 });
  const files = (round) => ({ [`round-${round}/checks.md`]: recorded("FAIL\n\n## Summary\n\nTouches .github/.", 4) });
  const again = tick({ jobs: [gate(1)], data: { 12: data(12, { files: files(1), pr: pr() }) } });
  assert.equal(again.jobs[0].stage, "build");
  assert.equal(again.jobs[0].round, 2);
  assert.equal(only(again, "comment")[0].number, 34);
  assert.deepEqual(only(again, "dispatch")[0].inputs, { issue: "12", round: "2", ref: BRANCH });

  const last = tick({ jobs: [gate(3)], data: { 12: data(12, { files: files(3), pr: pr() }) } });
  assert.equal(last.jobs[0].stage, "needs-human");
  assert.deepEqual(last.jobs[0].blocked, { stage: "build" });
  assert.match(last.jobs[0].reason, /no rounds left \(round 3 of 3\)/);
  assert.deepEqual(only(last, "pr_ready").map((e) => e.number), [34]);
  assert.deepEqual(only(last, "labels")[0].add, ["factory:needs-human"]);
  assert.deepEqual(dispatched(last), []);
});

test("gate PASS fans out to every reviewer of the job", () => {
  const plan = tick({
    jobs: [job({ stage: "gate", seq: 4, round: 1, pr: 34, branch: BRANCH, reviewers: ["code", "ux", "ui"] })],
    data: { 12: data(12, { pr: pr(), files: { "round-1/checks.md": recorded("PASS\n\n## Summary\n\nAll green.", 4) } }) },
  });
  assert.equal(plan.jobs[0].stage, "review");
  assert.deepEqual(dispatched(plan), ["factory-review-code.lock.yml", "factory-review-ux.lock.yml", "factory-review-ui.lock.yml"]);
  assert.deepEqual(plan.jobs[0].active_runs.map((run) => run.lens), ["code", "ux", "ui"]);
});

test("review fan-in: the approver runs only after all three reviewers report", () => {
  const lenses = ["code", "ux", "ui"];
  const reviewing = job({
    stage: "review", seq: 5, round: 1, pr: 34, branch: BRANCH, reviewers: lenses,
    active_runs: lenses.map((lens, i) => running({ workflow: `factory-review-${lens}.lock.yml`, lens, run_id: i + 1 })),
  });
  const runs = { 1: { status: "completed", conclusion: "success", updated_at: NOW }, 2: { status: "completed", conclusion: "success", updated_at: NOW }, 3: { status: "in_progress" } };
  const review = (verdict, seq = 5) => recorded(`${verdict}\n\n## Summary\n\n${verdict} from a reviewer.`, seq);
  const two = { "round-1/review-code.md": review("PASS"), "round-1/review-ux.md": review("PASS"), "round-1/review-ui.md": review("CHANGES", 4) };
  const waiting = tick({ jobs: [reviewing], data: { 12: data(12, { pr: pr(), runs, files: two }) } });
  assert.equal(waiting.jobs[0].stage, "review");
  assert.deepEqual(waiting.effects, []);

  const all = { ...two, "round-1/review-ui.md": review("PASS") };
  const approved = tick({ jobs: [reviewing], data: { 12: data(12, { pr: pr(), runs, files: all }) } });
  assert.equal(approved.jobs[0].stage, "approve");
  assert.deepEqual(dispatched(approved), ["factory-approve.lock.yml"]);

  const changes = { ...two, "round-1/review-ui.md": review("CHANGES") };
  const again = tick({ jobs: [reviewing], data: { 12: data(12, { pr: pr(), runs, files: changes }) } });
  assert.equal(again.jobs[0].stage, "build");
  assert.equal(again.jobs[0].round, 2);
  assert.match(only(again, "comment")[0].body, /#### ui\n\nCHANGES from a reviewer/);
});

test("a crashed reviewer is run again on its own; the other reports stand", () => {
  const reviewing = job({
    stage: "review", seq: 5, round: 1, pr: 34, branch: BRANCH, reviewers: ["code", "ux"],
    active_runs: [running({ workflow: "factory-review-code.lock.yml", lens: "code", run_id: 1 }), running({ workflow: "factory-review-ux.lock.yml", lens: "ux", run_id: 2 })],
  });
  const runs = { 1: { status: "completed", conclusion: "success", updated_at: NOW }, 2: { status: "completed", conclusion: "failure", updated_at: NOW } };
  const files = { "round-1/review-code.md": recorded("PASS\n\n## Summary\n\nok", 5) };
  const plan = tick({ now: later(5), jobs: [reviewing], data: { 12: data(12, { pr: pr(), runs, files }) } });
  assert.equal(plan.jobs[0].stage, "review");
  assert.deepEqual(only(plan, "dispatch").map((e) => e.lens), ["ux"]);
  assert.deepEqual(plan.jobs[0].active_runs.map((run) => `${run.lens}:${run.attempt}`), ["code:1", "ux:2"]);
});

test("auto_merge decides what the router does after APPROVE", () => {
  const approving = (risk) => job({ stage: "approve", seq: 6, round: 1, risk, pr: 34, branch: BRANCH });
  const files = { "decision.md": recorded("APPROVE\n\n## Summary\n\nGood to go.", 6) };
  const run = (risk, cfg) => tick({ cfg, jobs: [approving(risk)], data: { 12: data(12, { pr: pr(), files }) } });

  const low = run("low", config());
  assert.equal(low.jobs[0].stage, "merging");
  assert.deepEqual(dispatched(low), ["factory-merge.yml"]);

  for (const risk of ["medium", "high"]) {
    const held = run(risk, config());
    assert.equal(held.jobs[0].stage, "needs-human");
    assert.deepEqual(only(held, "pr_ready").map((e) => e.number), [34]);
    assert.deepEqual(only(held, "labels")[0].add, ["factory:needs-human"]);
    assert.match(only(held, "comment")[0].body, /Auto-merge is off for .* risk: merge this pull request/);
    assert.deepEqual(dispatched(held), []);
  }
  const everything = config({ auto_merge: { low: true, medium: true, high: true } });
  const nothing = config({ auto_merge: { low: false, medium: false, high: false } });
  for (const risk of ["low", "medium", "high"]) {
    assert.equal(run(risk, everything).jobs[0].stage, "merging");
    assert.equal(run(risk, nothing).jobs[0].stage, "needs-human");
  }
});

test("a failed or cancelled run is retried once after it settles, then the job goes to a person", () => {
  const spec = (attempt) => job({ stage: "spec", seq: 2, active_runs: [running({ workflow: "factory-spec.lock.yml", attempt })] });
  const failed = { 7: { status: "completed", conclusion: "cancelled", updated_at: NOW } };
  const early = tick({ now: later(0.5), jobs: [spec(1)], data: { 12: data(12, { runs: failed }) } });
  assert.deepEqual(early.effects, []);

  const retried = tick({ now: later(5), jobs: [spec(1)], data: { 12: data(12, { runs: failed }) } });
  assert.equal(retried.jobs[0].stage, "spec");
  assert.deepEqual(dispatched(retried), ["factory-spec.lock.yml"]);
  assert.equal(retried.jobs[0].active_runs[0].attempt, 2);
  assert.equal(retried.jobs[0].active_runs[0].run_id, null);

  const url = "https://github.com/o/r/actions/runs/7";
  const gaveUp = tick({ now: later(5), jobs: [spec(MAX_ATTEMPTS)], data: { 12: data(12, { runs: { 7: { ...failed[7], html_url: url } } }) } });
  assert.equal(gaveUp.jobs[0].stage, "needs-human");
  assert.deepEqual(gaveUp.jobs[0].blocked, { stage: "spec" });
  assert.equal(gaveUp.jobs[0].reason, `factory-spec.lock.yml ended (cancelled) without a report, after 2 attempts; last run: ${url}`);
});

test("a run that never started, or whose dispatch failed, is retried", () => {
  const lost = job({ stage: "intake", active_runs: [running({ workflow: "factory-intake.lock.yml", run_id: null })] });
  assert.deepEqual(dispatched(tick({ now: later(60), jobs: [lost] })), []);
  assert.deepEqual(dispatched(tick({ now: later(121), jobs: [lost] })), ["factory-intake.lock.yml"]);
  const refused = job({ stage: "intake", active_runs: [running({ workflow: "factory-intake.lock.yml", run_id: null, error: "HTTP 422" })] });
  assert.deepEqual(dispatched(tick({ jobs: [refused] })), ["factory-intake.lock.yml"]);
});

test("a pull request merged or closed by a person ends the job", () => {
  const waiting = job({ stage: "needs-human", seq: 7, round: 1, pr: 34, branch: BRANCH });
  const merged = tick({ jobs: [waiting], data: { 12: data(12, { pr: pr({ state: "closed", merged: true }) }) } });
  assert.equal(merged.jobs[0].stage, "merged");
  assert.deepEqual(only(merged, "issue_close").map((e) => e.number), [12]);
  assert.deepEqual(only(merged, "labels")[0].remove.sort(), ["factory:needs-human", "factory:needs-info"]);

  const closed = tick({ jobs: [waiting], data: { 12: data(12, { pr: pr({ state: "closed" }) }) } });
  assert.equal(closed.jobs[0].stage, "rejected");
  assert.deepEqual(only(closed, "pr_close"), []);

  const unlabeled = tick({ jobs: [waiting], data: { 12: data(12, { pr: pr(), issue: openIssue(12, { labels: [] }) }) } });
  assert.equal(unlabeled.jobs[0].stage, "rejected");
  assert.deepEqual(only(unlabeled, "pr_close").map((e) => e.number), [34]);
});

test("commands: only writers are obeyed, and each comment is read once", () => {
  const waiting = job({ stage: "needs-human", seq: 7, round: 3, pr: 34, branch: BRANCH, blocked: { stage: "build" } });
  const stranger = tick({ jobs: [waiting], data: { 12: data(12, { pr: pr(), comments: [comment(40, "eve", "/factory reject no", { permission: "read" })] }) } });
  assert.equal(stranger.jobs[0].stage, "needs-human");
  assert.match(only(stranger, "comment")[0].body, /only people with write access/);
  assert.equal(stranger.jobs[0].comment_cursor, 40);

  const seen = tick({ jobs: [stranger.jobs[0]], data: { 12: data(12, { pr: pr(), comments: [comment(40, "eve", "/factory reject no", { permission: "read" })] }) } });
  assert.deepEqual(seen.effects, []);
});

test("/factory feedback starts a new round with a fresh budget", () => {
  const waiting = job({ stage: "needs-human", seq: 7, round: 3, pr: 34, branch: BRANCH, blocked: { stage: "build" } });
  const files = { "spec.md": recorded("READY\n\n## Summary\n\nok", 2) };
  const plan = tick({ jobs: [waiting], data: { 12: data(12, { pr: pr(), files, comments: [comment(41, "bob", "/factory feedback use CSS variables")] }) } });
  const next = plan.jobs[0];
  assert.equal(next.stage, "build");
  assert.equal(next.round, 4);
  assert.equal(next.budget_start, 4);
  assert.equal(next.feedback_count, 1);
  assert.equal(next.blocked, null);
  assert.equal(plan.writes.find((w) => w.path === "jobs/12/feedback-1.md").content.includes("use CSS variables"), true);
  assert.deepEqual(only(plan, "labels")[0].remove, ["factory:needs-human"]);
  assert.deepEqual(only(plan, "dispatch")[0].inputs, { issue: "12", round: "4", ref: BRANCH });
});

test("/factory reject, retry and status", () => {
  const waiting = job({ stage: "needs-human", seq: 7, round: 1, pr: 34, branch: BRANCH, blocked: { stage: "spec" } });
  const say = (body, base = waiting) => tick({ jobs: [base], data: { 12: data(12, { pr: pr(), comments: [comment(42, "bob", body)] }) } });

  const rejected = say("/factory reject not now");
  assert.equal(rejected.jobs[0].stage, "rejected");
  assert.deepEqual(only(rejected, "pr_close").map((e) => e.number), [34]);
  assert.match(only(rejected, "comment")[0].body, /Rejected by @bob: not now/);

  const retried = say("/factory retry");
  assert.equal(retried.jobs[0].stage, "spec");
  assert.deepEqual(dispatched(retried), ["factory-spec.lock.yml"]);

  const restarted = tick({
    jobs: [rejected.jobs[0]],
    data: { 12: data(12, { issue: openIssue(12, { labels: [] }), comments: [comment(43, "bob", "/factory retry")] }) },
  });
  assert.equal(restarted.jobs[0].stage, "intake");
  assert.deepEqual(only(restarted, "labels")[0].add, ["factory"]);

  const status = say("/factory status");
  assert.equal(status.jobs[0].stage, "needs-human");
  assert.deepEqual(status.effects.map((e) => e.type), ["status"]);

  assert.match(only(say("/factory deploy"), "comment")[0].body, /did not understand/);
});

test("a job whose plan fails keeps its state and does not stop the others", () => {
  const broken = job({ issue: 3, stage: "needs-info", branch: "factory/3-x" });
  const fine = job({ issue: 12, stage: "spec", seq: 2 });
  const plan = tick({
    jobs: [broken, fine],
    data: {
      3: data(3, { pr: pr({ number: 30, state: "closed", merged: true }) }),
      12: data(12, { files: { "spec.md": recorded("READY\n\n## Summary\n\nok", 2) } }),
    },
  });
  assert.equal(plan.errors.length, 1);
  assert.match(plan.errors[0], /#3: .*illegal transition needs-info -> merged/);
  assert.equal(plan.jobs[0].stage, "needs-info");
  assert.equal(plan.jobs[1].stage, "build");
});
