---
name: factory-operator
description: Explains and operates this repository's software factory, the GitHub Actions pipeline that turns issues labeled `factory` into merged pull requests. Use it to answer questions such as "where is #12?", "why did #12 escalate?" or "what did the reviewers say?", to read the factory's state and board, and to give the factory a /factory command for a maintainer.
---

# Operating the software factory

The software factory of this repository turns issues labeled `factory` into pull requests and
merges them when its policy allows. It runs entirely in GitHub Actions:

- **Factory router** (`.github/workflows/factory-router.yml`) is the only part that decides.
  On every event and every 15 minutes it reads each job, moves it to its next stage, starts the
  stage's workflow, and updates the labels and one "Factory status" comment per issue.
- **Stages** are workflows. Agentic ones (Copilot): `factory-intake`, `factory-spec`,
  `factory-build`, `factory-review-<lens>`, `factory-approve`. Deterministic ones:
  `factory-gate` (protected paths, then the project's checks) and `factory-merge`.
- **Settings** are in `.github/factory/config.json`: how many jobs run at once
  (`concurrency`), rounds per job (`max_rounds`), reviewers per risk and surface, protected
  paths, and `auto_merge` per risk level.

## Where the state is

Everything the factory knows is on the **`factory-state` branch** (the `state_branch` of the
config). Read it; never edit it by hand, and never push to it.

```text
BOARD.md                      every job: stage, round, risk, reviewers, PR, run links
jobs/<issue>/job.json         stage, round, risk, surfaces, reviewers, branch, pr, history
jobs/<issue>/issue.md         the request as the agents saw it
jobs/<issue>/intake.md        spec.md  decision.md  merge.md  feedback-<k>.md
jobs/<issue>/round-<N>/       build.md  checks.md  checks.log  review-<lens>.md
```

Read it with git or the API:

```bash
git fetch origin factory-state
git show origin/factory-state:BOARD.md
git show origin/factory-state:jobs/12/job.json
gh api "repos/{owner}/{repo}/contents/jobs/12/decision.md?ref=factory-state" --jq .content | base64 -d
```

Each report starts with its verdict on the first line and has a `## Summary`; the formats are
in the `factory-job-files` skill. A report counts only for the visit of the stage it was
written in (the `seq` in its last line matches `seq` in `job.json`).

## Stages

| Stage | Meaning | Next |
| --- | --- | --- |
| `intake` | the intake agent decides | `spec`, `needs-info`, `rejected` |
| `needs-info` | waiting for the issue author's answer | `intake` when the author replies |
| `spec` | the spec writer writes `spec.md` | `build`, or `needs-human` on ESCALATE |
| `build` | the builder works on round N of the pull request | `gate` |
| `gate` | protected paths and checks of round N | `review` on PASS, `build` on FAIL |
| `review` | the reviewers of the job, in parallel | `approve` when all pass, `build` otherwise |
| `approve` | the approver decides | `merging` or `needs-human` (by `auto_merge`) |
| `merging` | `factory-merge` updates, re-checks and merges | `merged`, or `needs-human` |
| `needs-human` | waiting for a maintainer | see the commands below |
| `merged`, `rejected` | finished | `/factory retry` restarts a rejected job |

A job that runs out of rounds (`max_rounds`), a stage that escalates, a stage run that fails
twice, and a merge that fails all go to `needs-human`. The reason is the last entry of
`history` in `job.json` and the `reason` field; the status comment on the issue shows it too.

## Answering questions

- **"Where is #12?"**: `stage`, `round` and `active_runs` in `jobs/12/job.json`, or its row in
  `BOARD.md`.
- **"Why did #12 escalate / stop?"**: `reason` and the last `history` entries of `job.json`,
  then the report of that stage: `decision.md` (approver), `spec.md` (spec writer), the last
  round's `checks.md` and `review-*.md`, or `merge.md`.
- **"What did the reviewers say?"**: `round-<N>/review-*.md` for the job's last round N.
- **"Why did the gate fail?"**: `round-<N>/checks.md`, then the end of `checks.log`.
- **"Is it stuck?"**: an entry of `active_runs` with no report for a long time. The router
  retries a failed or lost run once, after `stage_timeout_minutes`, then hands the job to a
  person. Look at the run (its `run_id`) with `gh run view <id>`.

Quote the reports; do not guess what an agent thought.

## Commands

Maintainers (write access) steer a job with a comment on its issue or pull request. The
router reads it at its next tick.

| Comment | Effect |
| --- | --- |
| `/factory feedback <text>` | Records `feedback-<k>.md`. On a `needs-human` job it starts a new build round with a fresh round budget (or goes back to intake or spec when there is no spec yet); otherwise the next build round reads it. |
| `/factory reject <reason>` | Rejects the job: comments the reason, removes the labels, closes the pull request. |
| `/factory retry` | Runs the current stage again after a failed run; on a `needs-human` job, retries the stage that stopped; on a `rejected` job, starts it again at intake. |
| `/factory status` | Refreshes the status comment. |

When you post a command for a maintainer, show them the exact comment and post it only after
they agree, with `gh issue comment <number> --body "<comment>"`. Merging the pull request by
hand finishes the job as `merged`; closing it rejects the job. Removing the `factory` label
rejects the job too.

## What not to do

- Do not edit `factory-state`, `job.json` or the reports by hand: the router is their only
  writer, and it refuses moves its transition table does not allow.
- Do not push to a job's branch while its job is active; give `/factory feedback` instead.
- Do not change `.github/` on a job's branch: the gate fails every round that does.
