import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runRouter } from "../kit/.github/factory/lib/router.mjs";
import { readJob } from "../kit/.github/factory/lib/state.mjs";
import { STATUS_MARKER } from "../kit/.github/factory/lib/board.mjs";
import { config, fakeGitHub, sh, stateRepo, tempDir } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../kit/.github/factory/bin/factory.mjs", import.meta.url));
const cli = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", ...options });
const quiet = () => {};

test("router ticks and the record CLI move a job through the state branch", async () => {
  const repo = stateRepo();
  const gh = fakeGitHub({
    issues: [{ number: 5, title: "Add subtract", body: "Add a subtract function.", user: "ann", state: "open", labels: ["factory"] }],
  });
  // A stage run starts with the state its dispatch was planned with.
  const dispatch = gh.dispatch;
  gh.dispatch = async (workflow, ref, inputs) => {
    const seen = repo.clone(`at-dispatch-${gh.calls.length}`);
    assert.ok(fs.existsSync(path.join(seen, `jobs/${inputs.issue}/issue.md`)), "issue.md is pushed before the dispatch");
    assert.equal(readJob(seen, Number(inputs.issue)).active_runs.at(-1).workflow, workflow);
    return dispatch(workflow, ref, inputs);
  };

  const first = await runRouter({ gh, stateDir: repo.clone("tick-1"), config: config(), log: quiet });
  assert.deepEqual(first.errors, []);
  assert.deepEqual(gh.calls.filter((c) => c.type === "dispatch").map((c) => [c.workflow, c.ref, c.inputs]), [
    ["factory-intake.lock.yml", "main", { issue: "5", round: "0", ref: "main" }],
  ]);
  const status = gh.calls.find((c) => c.type === "createComment");
  assert.ok(status.body.startsWith(STATUS_MARKER));

  // The intake run records its report through the CLI, as the factory_report job does.
  const stage = repo.clone("intake");
  const job = readJob(stage, 5);
  assert.equal(job.active_runs[0].run_id, 5000);
  assert.equal(job.status_comment_id, 1000);
  assert.match(fs.readFileSync(path.join(stage, "jobs/5/issue.md"), "utf8"), /Add a subtract function/);
  assert.match(fs.readFileSync(path.join(stage, "BOARD.md"), "utf8"), /\| \[#5\]\(https:\/\/github.com\/acme\/app\/issues\/5\) \| Add subtract \| intake \|/);

  const output = path.join(repo.root, "agent_output.json");
  fs.writeFileSync(output, JSON.stringify({
    items: [{ type: "factory_report", content: "ACCEPT\nRisk: low\nSurfaces: none\nSlug: add-subtract\n\n## Summary\n\nAdd subtract(a, b).\n" }],
  }));
  const recorded = cli(["record", "--state-dir", stage, "--kind", "intake", "--issue", "5", "--agent-output", output, "--run-id", "5000", "--workflow", "factory-intake"]);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.match(recorded.stdout, /recorded jobs\/5\/intake.md \(ACCEPT\)/);

  const second = await runRouter({ gh, stateDir: repo.clone("tick-2"), config: config(), log: quiet });
  assert.deepEqual(second.errors, []);
  const after = readJob(repo.clone("check"), 5);
  assert.equal(after.stage, "spec");
  assert.deepEqual(after.reviewers, ["code-quick"]);
  assert.equal(after.branch, "factory/5-add-subtract");
  assert.deepEqual(gh.calls.filter((c) => c.type === "dispatch").map((c) => c.workflow), ["factory-intake.lock.yml", "factory-spec.lock.yml"]);
  assert.ok(gh.calls.some((c) => c.type === "updateComment" && c.id === 1000 && c.body.includes("`spec`")));
  const ids = "router: run and comment ids";
  assert.deepEqual(sh(repo.clone("log"), "log", "--format=%s", "-5").trim().split("\n"),
    [ids, "router: #5 intake->spec", "intake: #5 ACCEPT", ids, "router: #5 new->intake"]);
});

test("the record CLI refuses a report for another stage and stores nothing", () => {
  const repo = stateRepo();
  const dir = repo.clone("work");
  fs.mkdirSync(path.join(dir, "jobs", "7"), { recursive: true });
  fs.writeFileSync(path.join(dir, "jobs", "7", "job.json"), JSON.stringify({ issue: 7, stage: "intake", seq: 1, round: 0, reviewers: [] }));
  const file = path.join(repo.root, "spec.md");
  fs.writeFileSync(file, "READY\n\n## Summary\n\nok\n");
  const result = cli(["record", "--state-dir", dir, "--kind", "spec", "--issue", "7", "--file", file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /error: job #7 is in stage intake, not spec/);
  assert.equal(fs.existsSync(path.join(dir, "jobs", "7", "spec.md")), false);
});

test("the record CLI skips a report for a job a person already finished", () => {
  const repo = stateRepo();
  const dir = repo.clone("work");
  fs.mkdirSync(path.join(dir, "jobs", "7"), { recursive: true });
  fs.writeFileSync(path.join(dir, "jobs", "7", "job.json"), JSON.stringify({ issue: 7, stage: "merged", seq: 9, round: 1, reviewers: [] }));
  const file = path.join(repo.root, "decision.md");
  fs.writeFileSync(file, "APPROVE\n\n## Summary\n\nok\n");
  const result = cli(["record", "--state-dir", dir, "--kind", "decision", "--issue", "7", "--round", "1", "--file", file]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /::notice::report not recorded: job #7 is already merged/);
  assert.equal(fs.existsSync(path.join(dir, "jobs", "7", "round-1")), false);
});

test("the protected CLI lists changed files under protected_paths", () => {
  const dir = tempDir();
  sh(dir, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "a.js"), "1\n");
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  sh(dir, "checkout", "-q", "-b", "job");
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "workflows", "ci.yml"), "on: push\n");
  fs.writeFileSync(path.join(dir, "a.js"), "2\n");
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "job");
  const result = cli(["protected", "--base", "main"], { cwd: dir });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), ".github/workflows/ci.yml");
});

test("the protected CLI ignores a protected file the branch set to the base's newer content", () => {
  const dir = tempDir();
  const commit = (message) => {
    sh(dir, "add", "-A");
    sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
  };
  fs.mkdirSync(path.join(dir, ".github"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "config.json"), "{ \"medium\": false }\n");
  fs.writeFileSync(path.join(dir, ".github", "other.yml"), "a\n");
  sh(dir, "init", "-q", "-b", "main");
  commit("base");
  sh(dir, "checkout", "-q", "-b", "job");
  fs.writeFileSync(path.join(dir, "a.js"), "1\n");
  commit("job");
  sh(dir, "checkout", "-q", "main");
  fs.writeFileSync(path.join(dir, ".github", "config.json"), "{ \"medium\": true }\n");
  commit("main moves on");
  sh(dir, "checkout", "-q", "job");
  // The builder "undoes" against the newer base, and also changes another protected file.
  sh(dir, "checkout", "main", "--", ".github/config.json");
  fs.writeFileSync(path.join(dir, ".github", "other.yml"), "b\n");
  commit("revert against main");
  const result = cli(["protected", "--base", "main"], { cwd: dir });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), ".github/other.yml");
});

test("the CLI explains its usage", () => {
  const result = cli(["bogus"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: factory.mjs <reconcile\|record\|board\|checkout-state\|init-state\|protected\|doctor>/);
});
