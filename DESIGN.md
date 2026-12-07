# Design

How the software factory works, and why it is built this way. To install and use it, see
[README.md](README.md).

## The idea

A software factory turns a request into a merged change through a fixed line of stages, each
done by a specialist: someone decides whether to take the request at all, someone writes
down what "done" means, someone builds it, a machine checks it, reviewers read it, and
someone approves it. The work goes back to the builder until it passes, and to a person when
it does not converge.

The ideas come from the ZazenCodes software factory (v2): intake at the door, risk-based
routing of reviewers, a scripted gate before any reviewer, a single writer of the state, one
pull request per issue, and approval by merging. That factory runs in one Claude Code session
on a developer's machine. This one runs every stage in GitHub Actions and keeps its state in
the repository, so it needs no machine of its own. No code or prompt text of the original is
used.

## Two kinds of stages

**Judgment** is done by agents: the intake, the spec writer, the builder, the reviewers and
the approver. Each is a [GitHub Agentic Workflow](https://github.github.com/gh-aw/) (gh-aw):
a Markdown file whose frontmatter declares triggers, tools, network access and outputs, and
whose body is the prompt. gh-aw compiles it to a `.lock.yml` workflow. The agent runs with a
read-only token behind a network firewall; anything it wants to change in GitHub, it asks for
through a **safe output**, which a separate job with write permissions validates and carries
out. Each workflow names its agent (`engine.agent: factory-<role>`), whose instructions are
an `.agent.md` file in `.github/agents/`, so the same agents also work in Copilot Chat.

**Bookkeeping** is done by deterministic workflows that run a Node script without
dependencies, `.github/factory/bin/factory.mjs`: the router, the gate and the merge. They
handle everything that must not depend on a model's judgment, and cannot be talked into
anything by the text of an issue.

## The router: a reconcile loop

There is no orchestrating agent. `factory-router.yml` runs on every event that can move a
job (a label, a comment, a closed pull request, the end of a stage) and every 15 minutes.
Each run is one **reconcile tick**: it reads the state of every job and what GitHub says
(issues, pull requests, comments, runs), plans each job's next step as a pure function
(`reconcile.mjs`), then carries out the plan: transitions, labels, comments, pull request
changes and `workflow_dispatch` of the next stage.

Because the router compares the desired state with the actual one instead of reacting to
single events, nothing is lost when an event is: a cancelled run, a failed dispatch or a
missed webhook is found by the next tick. Runs of the router never overlap (one concurrency
group), so `job.json` has one writer at a time.

A stage run that fails, or that ends or times out (`stage_timeout_minutes`) without a report,
is retried once; the second time, the job goes to a person.

## State: a branch of the repository

All state is on the orphan branch `factory-state`, as files anyone can read on github.com:

```text
BOARD.md                    every job: stage, round, risk, reviewers, pull request, runs
jobs/<issue>/job.json       the job: stage, round, risk, reviewers, branch, history
jobs/<issue>/issue.md       the request, as the agents see it
jobs/<issue>/intake.md  spec.md  decision.md  merge.md  feedback-<k>.md
jobs/<issue>/round-<N>/build.md  checks.md  checks.log  review-<lens>.md
```

Only the router writes `job.json`, and `state.mjs` holds the table of legal transitions
between stages; a move it does not allow is refused, whoever asks for it. Other writers
(the stages' reports, the gate) add files of their own, so their commits never conflict;
every write is a commit pushed with fetch, rebase and retry.

Each visit of a stage has a sequence number (`seq` in `job.json`), and every recorded report
ends with the `seq` and the run that wrote it. The router accepts a report only for the
current visit, so a late report of an earlier, retried run cannot move the job.

Labels (`factory`, `factory:needs-info`, `factory:needs-human`) and one status comment per
issue, edited in place, mirror the state for people; they are views, not the source of truth.

## How an agent reports

Every agentic stage ends the same way: the agent calls one custom safe output,
`factory_report`, with its whole report, whose first line is the verdict. The trusted
`factory-report` job, running the factory's code from the default branch, checks the report
against the format of its stage (`record.mjs`), commits it to the state branch and wakes the
router. A report with the wrong format, for the wrong stage or for an old visit is refused.
Agents never write state, labels or comments: the router posts comments from the recorded
reports.

The formats are in the `factory-job-files` skill, which every stage loads. Every stage reads
the job folder, fetched from the state branch into `.factory-job/` before the agent starts.

## The line

| Stage | Who | Result |
| --- | --- | --- |
| intake | agent, read-only commands, no GitHub access | ACCEPT with risk, surfaces and slug; NEEDS-INFO with a question; or REJECT |
| spec | agent | READY with `spec.md` (summary, acceptance criteria, out of scope), or ESCALATE |
| build | agent | BUILT or BLOCKED; round 1 opens a draft pull request on `factory/<issue>-<slug>`, later rounds push to it |
| gate | script | FAIL if the diff touches `protected_paths` or a check fails, else PASS |
| review | agents, in parallel | one PASS or CHANGES report per reviewer; the job waits for all of them |
| approve | agent | APPROVE or ESCALATE, reading the spec, the diff and every report |
| merging | script | updates the branch, runs the gate again, merges with `gh pr merge`: MERGED or FAILED |

A gate failure or any CHANGES sends the job back to build, with the reports of the round for
the builder to fix. After `max_rounds` rounds, the job goes to a person.

**Risk chooses the reviewers and the merge.** The intake grades each job low, medium or high
risk and names the surfaces it touches (`ui`, `security`). `config.json` maps them to
reviewers: by default a quick code review (a small model) for low risk, a full one for medium
and high risk, plus the `ux` and `ui` reviewers for the user interface and the `security`
reviewer for sensitive code. gh-aw fixes a workflow's model when it compiles, so routing to a
cheaper model means routing to another workflow (`code-quick` or `code`).

`auto_merge` decides, per risk, what an APPROVE does: merge, or mark the pull request ready
and wait for a person, who approves by merging. By default only low risk merges by itself.

**The gate cannot be changed by the job it judges.** The checks are the reusable workflow
`factory-checks.yml`, called from the default branch, and `protected_paths` (by default
`.github/**`) fails every round whose diff touches the factory, the agents or the checks.

**The merge is a script.** gh-aw's own merge output refuses to merge into the default branch,
and a merge should not be a judgment anyway. `factory-merge.yml` merges with `gh pr merge`, so
branch protection still applies; any failure hands the job to a person with the reason.

## People in the loop

People with write access steer a job with `/factory feedback`, `/factory reject`,
`/factory retry` and `/factory status` on its issue or pull request; the router checks each
author's permission through the API. An author's reply resumes a `needs-info` job. Merging
the pull request by hand finishes the job; closing it or the issue, or removing the label,
rejects it.

Questions ("why did #12 stop?") go to Copilot, not to the factory: the `factory-operator`
skill teaches Copilot Chat or CLI to read the state branch and explain a job.

## Install

The kit is installed by a coding agent that follows [INSTALL.md](INSTALL.md), because each
repository needs its own checks, network allowlist and Copilot billing, and gh-aw compiles
the lock files with them. The agent tailors the files, compiles them with a pinned gh-aw
version and opens a pull request; a person adds the token, merges, and runs **Factory
setup**, which creates the labels and the state branch and checks the installation.

## Decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Agent runtime | gh-aw on the Copilot engine | Runs in Actions with a read-only agent and validated outputs, and uses `.github/agents` |
| Builder | a gh-aw workflow, not an issue assigned to Copilot coding agent | Known branch names, a known end of the run, and no user token to assign issues |
| Orchestrator | a deterministic reconcile loop | Fan-in, retries and limits are bookkeeping; a script is cheaper and cannot be prompt-injected |
| State | an orphan branch, `job.json` written only by the router | Versioned, visible, no external store, and one writer that refuses illegal moves |
| Agent to state | one `factory_report` safe output per stage | Agents get no write token, and every report is checked before it is stored |
| Model per risk | a workflow per model (`code-quick`, `code`) | gh-aw sets models at compile time |
| Merge | a deterministic workflow with `gh pr merge`, `auto_merge` per risk | Branch protection applies, and only low risk merges unattended by default |
| Scripts | Node `.mjs` without dependencies | Present on every runner, testable with `node --test` |
| Commands | fixed `/factory` commands, questions through Copilot | State changes stay deterministic |

Alternatives that were set aside:

- **Assigning each job to Copilot coding agent.** Simpler to write, but it needs a user token,
  chooses its own branch names, signals its end only by a review request, and gives no
  control between stages. It may come back as an alternative builder.
- **gh-aw `repo-memory` for state.** Agents would write the state themselves, and its merges
  let the last writer win, which breaks the single writer and the legal transitions.
- **Issue comments or GitHub Projects as state.** Comments can be edited by anyone with write
  access, and Projects need a token or an app in personal repositories. The status comment
  stays as a view.
- **One long-running orchestrator workflow.** Jobs take hours; Actions runs are short. An
  event-driven router fits them.

## Limits

- One factory per repository; no organization-wide factory.
- No cost totals per job; each run's use is visible with `gh aw audit`.
- No free-form chat with the factory; Copilot with the `factory-operator` skill answers
  questions.
- Upgrading an installed factory to a newer kit is not automated yet: install again.
