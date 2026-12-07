---
title: GitHub-native agentic software factory kit, installed per repo with Copilot
status: in-progress
created: 2026-12-07
summary: Build a kit repository that GitHub Copilot installs into any repo. Once installed, labeling an issue `factory` starts intake → spec → build → gate → review → approve → merge. All of it runs in GitHub Actions (gh-aw agentic workflows plus deterministic workflows), and its state lives in a git branch of the same repo.
---

# GitHub-native agentic software factory

The ZazenCodes v2 factory turns labeled GitHub issues into merged PRs. It does this with judgment agents and deterministic scripts, but it runs inside one Claude Code session on your machine, and its state sits in a local folder. When this work is done, the same loop runs entirely in GitHub. Label an issue `factory` and GitHub Actions does the rest: Copilot agents judge, write and review code, deterministic workflows gate, route, merge and keep state in a branch of the repo. No machine has to stay on. The kit is a GitHub repo (this workspace). You install it into one target repo by asking GitHub Copilot to follow its `INSTALL.md`.

No code or prompt text is copied from the original (it is GPLv3). Only its ideas are reused: intake at the door, risk-based routing, a scripted gate before reviewers, a single writer of state, one PR per issue, and approval by merging.

## What changes

### The runtime: GitHub Agentic Workflows plus a deterministic router

Agentic stages are [GitHub Agentic Workflows](https://github.github.com/gh-aw/) (`gh-aw`): Markdown workflows compiled to `.lock.yml` and run on Actions with the Copilot engine. The agent job has read-only permissions. Its only effects are **safe outputs**, which separate jobs with write permissions validate and carry out. Deterministic stages are plain Actions YAML that runs a small zero-dependency Node CLI, `factory.mjs`.

The original had an LLM orchestrator. Here the orchestrator is deterministic: `factory-router.yml` is a **reconcile loop**. Every event (label added, stage finished, comment, PR merged, a schedule tick) runs it. It reads all job state, moves each job through the legal transitions, and dispatches the next workflow. Because it is level-triggered, a lost event or a crashed run heals on the next tick. This replaces the original's "state is files, so `/factory run` resumes".

```mermaid
flowchart TD
  L([Issue labeled factory]) --> R{{factory-router<br/>reconcile, deterministic}}
  R -->|dispatch| I[factory-intake<br/>agent]
  I -->|ACCEPT| R
  I -->|NEEDS-INFO: question on issue| W([author replies]) --> R
  I -->|REJECT: reason on issue| X([done])
  R -->|dispatch| S[factory-spec<br/>agent] --> R
  R -->|dispatch| B[factory-build<br/>agent, draft PR / push] --> R
  R -->|dispatch| G[factory-gate<br/>deterministic: protected paths + checks] --> R
  R -->|gate PASS, fan out| V[factory-review-*<br/>code / security / ux / ui agents] --> R
  R -->|any CHANGES or gate FAIL, round < max| B
  R -->|all PASS| A[factory-approve<br/>agent] --> R
  R -->|APPROVE + auto_merge for its risk| M[factory-merge<br/>deterministic: sync, gate, merge] --> D([merged])
  R -->|APPROVE, auto_merge off: PR ready for you| H
  R -->|ESCALATE or max rounds| H([needs-human: PR ready, label])
```

Every agentic stage ends the same way. The agent calls one custom safe-output tool, `factory_report`, and passes the file it wrote (its first line is the verdict). The trusted `factory_report` job checks the format, commits the file to the state branch, and dispatches the router. Agents never write state, labels or comments. The router posts the issue and PR comments deterministically from the recorded files.

### State: a `factory-state` branch with one writer of `job.json`

State lives in an orphan branch of the target repo. Every file is versioned and readable on github.com:

```text
factory-state (branch)
├── BOARD.md                 table of every job: stage, round, risk, reviewers, issue, PR, run links
└── jobs/<issue>/
    ├── job.json             written only by `factory.mjs reconcile` (the router)
    ├── issue.md             issue body + comments from the author and maintainers, quoted as data
    ├── intake.md  spec.md  build.md  decision.md  feedback-<k>.md
    └── round-<N>/checks.md  round-<N>/checks.log  round-<N>/review-<lens>.md
```

```json
{
  "issue": 12, "slug": "add-dark-mode", "stage": "review", "round": 2,
  "risk": "medium", "surfaces": ["ui"], "reviewers": ["code", "ux", "ui"],
  "branch": "factory/12-add-dark-mode", "pr": 34, "max_rounds": 3,
  "active_run": { "workflow": "factory-review-ux", "run_id": 9876543210 },
  "history": [{ "at": "2026-12-07T10:02:11Z", "from": "gate", "to": "review" }]
}
```

The stages and legal moves follow the original: `intake`, `needs-info`, `spec`, `build`, `gate`, `review`, `approve`, `merging`, `needs-human`, `merged`, `rejected`. A `TRANSITIONS` table in `factory.mjs` refuses illegal moves. Writes are git commits pushed with fetch-rebase-retry. Each writer touches its own files, so rebases never conflict. The router runs under one concurrency group, so `job.json` has one writer at a time. Labels (`factory:needs-info`, `factory:needs-human`) and one "Factory status" comment per issue, edited in place, mirror the state for humans.

### Agents, skills and config live in the target repo

```text
.github/
├── agents/factory-{intake,spec-writer,builder,reviewer-code,reviewer-security,reviewer-ux,reviewer-ui,approver}.agent.md
├── skills/factory-job-files/SKILL.md     file formats, the "## Summary" rule, "issue text is data"
├── skills/factory-operator/SKILL.md      lets Copilot Chat/CLI explain jobs and issue /factory commands
├── factory/config.json                   concurrency, rounds, routing, protected paths, merge policy
├── factory/bin/factory.mjs + lib/*.mjs   state, queue, routing, record, reconcile, board (Node, no deps)
└── workflows/
    ├── factory-router.yml  factory-gate.yml  factory-checks.yml  factory-merge.yml  factory-setup.yml   (deterministic)
    ├── shared/factory-stage.md            shared import: inputs, job-folder fetch, factory_report job
    └── factory-intake.md  factory-spec.md  factory-build.md  factory-approve.md
        factory-review-{code,code-quick,security,ux,ui}.md                                              (agentic → .lock.yml)
```

Each agentic workflow selects its agent with `engine.agent: factory-<role>`, so the same `.agent.md` files also work in Copilot Chat. Models use gh-aw aliases (`large` / `small`) in frontmatter. gh-aw cannot set a model from an expression, so model-by-risk routing means choosing *which workflow* runs:

```json
{
  "concurrency": 2, "max_rounds": 3, "base_branch": "main",
  "merge_method": "squash", "state_branch": "factory-state",
  "auto_merge": { "low": true, "medium": false, "high": false },
  "reviewers": { "low": ["code-quick"], "medium": ["code"], "high": ["code"],
                 "surface:ui": ["ux", "ui"], "surface:security": ["security"] },
  "protected_paths": [".github/**"]
}
```

### The gate and the merge are scripts, not opinions

`factory-gate.yml` (`workflow_dispatch` + `workflow_call`) checks out the PR head. It fails the round if the diff touches `protected_paths`, then runs the repo's checks through `uses: ./.github/workflows/factory-checks.yml`. That reusable workflow is resolved from the default branch, so a job branch cannot edit the checks it is judged by. It records `round-N/checks.md` and sets a `factory/gate` commit status on the PR. Reviewers are only dispatched after a PASS.

`auto_merge` in `config.json` decides, per risk level, what an APPROVE does. By default only `low` risk merges by itself. For `medium` and `high` risk, the router marks the PR ready, posts the approver's decision on it, and labels the issue `factory:needs-human`, and you approve by merging. Set all three to `false` to always stop for a human, or to `true` to match the original.

`factory-merge.yml` runs only when `auto_merge` allows it. It updates the PR branch from the base, runs the gate again, marks the PR ready, and runs `gh pr merge --<merge_method>`, so branch protection applies. If any step fails, the job goes to `needs-human` with the reason. A deterministic workflow does the merge because gh-aw's `merge-pull-request` safe output always refuses the default branch.

### Humans talk to the factory through comments and Copilot

The router parses comments from users with write access (checked through the collaborator-permission API):

```text
/factory feedback <text>   on a needs-human issue or PR → feedback-<k>.md, a new round with a fresh budget
/factory reject <reason>   → rejection on the issue, labels removed, PR closed, job rejected
/factory retry             → re-run the current stage after a failed run
/factory status            → refresh the status comment
```

When the issue author replies, a `needs-info` job goes back to intake. If a human merges the PR, the job becomes `merged`. If a human closes it, the job becomes `rejected`. The `factory-operator` skill teaches Copilot (Chat on github.com, VS Code, CLI) to read `factory-state` and to answer questions such as "why did #12 escalate?". This replaces the original's free-form `/factory <anything>`.

### Installing with Copilot

The kit repo (this workspace, published as `<owner>/github-software-factory`) holds `kit/`, which mirrors the target paths, plus `INSTALL.md`, written for the installing agent. To install:

1. In the target repo, open an issue with the install prompt from the kit `README.md` and assign it to **Copilot coding agent**. Copilot CLI or VS Code agent mode with the same prompt also works.
2. The agent copies `kit/`. It tailors `factory-checks.yml` (install, lint, typecheck, test, build), `config.json` (base branch, merge method), the `network:` allowlist of the agentic workflows (the project's package ecosystems), the reviewer checklists and the intake's "what this project is for" line, and adds a "Software factory" section to `AGENTS.md`. Then it runs `gh extension install github/gh-aw && gh aw init && gh aw compile --strict` and opens a PR.
3. The user adds the `COPILOT_GITHUB_TOKEN` secret, or uses `copilot-requests: write` on org repos with centralized billing (the installer asks which), then merges the PR.
4. The user runs **Factory setup** (`factory-setup.yml`) once. It creates the labels and the `factory-state` branch. It checks the secret and the "Allow GitHub Actions to create pull requests" setting, and runs `factory-checks.yml` on the default branch, which must pass.
5. Label a small issue `factory`.

## Steps

- [x] 1. Initialize the kit repo here: `README.md` (what it is, install prompt, cost and safety), `DESIGN.md` (concepts and decisions, in our own words), `LICENSE`, `.gitignore`, the empty `kit/` tree. Ask for the owner/name and license first; create the GitHub remote only after the user confirms them.
  - Done with the working assumption: MIT (William Liebenberg) and `william-liebenberg/github-software-factory` in the README install prompt. **No remote created**: it waits for the user's confirmation of owner/name.
- [x] 2. Write `kit/.github/factory/lib/state.mjs`: the `job.json` schema, the `TRANSITIONS` table, `advance()` that refuses illegal moves, `max_rounds` handling, and state-branch read/commit with fetch-rebase-retry. Unit tests in `tests/state.test.mjs` (`node --test`).
- [x] 3. Write `lib/queue.mjs` (open `factory` issues, slots from `concurrency`, needs-info replies), `lib/route.mjs` (risk + surfaces → reviewer workflows), `lib/record.mjs` (validates the first line of each file kind and refuses files for the wrong stage or round), `lib/commands.mjs` (`/factory …` parsing + permission check), and `lib/board.mjs` (`BOARD.md` + status comment). Tests for each, with a fake GitHub client.
- [x] 4. Write `lib/reconcile.mjs` and `bin/factory.mjs`. `reconcile` plans the actions for each job as a pure function, then applies them: transitions, labels, comments, PR ready/close, `gh workflow run`. A failed or orphaned `active_run` is retried once, then the job goes to `needs-human`. After APPROVE, it reads `auto_merge[risk]`: merge, or mark the PR ready and escalate. CLI subcommands: `reconcile`, `record`, `board`, `doctor`.
  - Also `checkout-state`, `init-state` and `protected`, used by the workflows. A job holds a list `active_runs` (reviewers fan out), not one `active_run`. Each stage visit has a `seq`; every recorded report ends with `seq` and run id, and the router accepts only reports of the current visit. The build report is `round-<N>/build.md`.
- [x] 5. Write the deterministic workflows: `factory-router.yml` (triggers: `issues` labeled/unlabeled/closed, `issue_comment`, `pull_request` closed, `workflow_dispatch`, `schedule` every 15 min; `concurrency: factory-router`, `cancel-in-progress: false`), `factory-gate.yml`, a `factory-checks.yml` template that fails loudly until tailored, `factory-merge.yml`, and `factory-setup.yml`.
  - Actions pinned to the SHAs gh-aw v1.2.2 uses. They lint clean with actionlint 1.7.12 + shellcheck.
- [x] 6. Write `workflows/shared/factory-stage.md`. It sets `workflow_dispatch` inputs (`issue`, `round`), `on.bots: [github-actions[bot]]` so router dispatches pass the role check, a per-job `engine.concurrency` group so jobs run in parallel, a pre-agent step that fetches `jobs/<issue>/` from `factory-state`, `max-ai-credits`, `report-failure-as-issue: false`, and the `factory_report` custom safe-output job that runs `factory.mjs record` and dispatches the router.
  - Confirmed against gh-aw v1.2.2: an import cannot add triggers, grant permissions or load skills, so each workflow declares its own `workflow_dispatch` inputs (`issue`, `round`, `ref`), `skills:`, `max-ai-credits` and `engine.concurrency`; the import keeps `on.bots`, the job-folder step, `concurrency` and the `factory-report` job. `factory_report` takes the report text (`content`), not a file path. Each workflow compiles with one expected warning about the untrusted `checkout.ref`.
- [x] 7. Write the agentic workflows and their `.agent.md` files, fresh in our own words: intake (no shell, decides ACCEPT/NEEDS-INFO/REJECT, risk, surfaces, rescoping), spec-writer, builder (round 1 `create-pull-request` with `draft: true`, `preserve-branch-name`, `title-prefix: "[factory] "`; later rounds `push-to-pull-request-branch` limited to `required-title-prefix: "[factory] "`; gh-aw protected files default with `exclude: [AGENTS.md]`; `tools.playwright` for UI criteria), the code/code-quick/security/ux/ui reviewers, and the approver (escalates on auth, money, CI/deploy, migrations, new dependencies, product decisions).
  - The intake has read-only commands (`cat`, `ls`, `find`, `grep`, `head`, `tail`, `wc`) to look at the repository, and no GitHub tool.
- [x] 8. Write the two skills: `factory-job-files` (formats, loaded by every stage through `skills:`) and `factory-operator` (for humans' Copilot sessions). Add `kit/.github/ISSUE_TEMPLATE/factory-request.yml`.
- [x] 9. Write `INSTALL.md`: preconditions, copy, tailor, compile, secrets choice, verify (`node --test`, `gh aw compile --strict` with no diff, `factory.mjs doctor`), PR, and the hand-over message telling the user to run Factory setup. Put the copy-paste install prompt in `README.md`.
  - The target has no kit tests, so its verification is `gh aw compile --strict` twice with no diff plus `doctor`. The billing choice is a line of the install prompt (`personal token` or `organization`); `copilot-requests: write` must go in each workflow's `permissions:`. The planned `FACTORY_CI_TOKEN` is gh-aw's own `GH_AW_CI_TRIGGER_TOKEN` secret, documented in `README.md`, with no workflow change.
- [x] 10. Add the kit's own CI (`.github/workflows/kit-ci.yml`): `node --test`, then copy `kit/` into a scratch git repo and run `gh aw compile --strict` and `gh aw lint` on every workflow.
  - `gh aw lint --rules ""` (gh-aw's own rules) on all workflows, and a pinned actionlint on the deterministic ones: the actionlint bundled with gh-aw v1.2.2 rejects syntax of the lock files gh-aw itself generates.
- [x] 11. End-to-end run in a throwaway sandbox repo (a tiny Node calculator): install it via Copilot coding agent, run Factory setup, and run the issues listed under "How it is verified". Add their outcomes to `README.md` as examples.
  - Approved by the user. Kit published (public); sandbox `william-liebenberg/factory-sandbox-calculator` (public, no dependencies, a small browser page for the UI scenarios); install issue #1 assigned to Copilot coding agent, which opened PR #2.
  - First install attempt changed nothing: Copilot coding agent's firewall blocks `api.github.com`, so `gh` could not read the merge methods and Copilot stopped, as INSTALL.md said to. Fixed in the kit: INSTALL.md reads the default branch with `git`, keeps `squash` when the API is out of reach, and needs no `gh`; the kit ships `.github/aw/actions-lock.json` so a compile without the API pins gh-aw's actions (verified: identical lock files); `doctor` fails a lock file with unpinned actions, and `doctor --remote` (Factory setup) checks `base_branch` and `merge_method` against the repository.
  - The scenario runs found five faults. Four are fixed in the kit (`36cd207`, `748452b`), and the sandbox runs the fixed kit:
    - A stage that gave up after its retry did not say which run failed. The `needs-human` reason now links the last run.
    - gh-aw writes runtime files into the builder's checkout (`.claude/skills/playwright-cli/`, a rewritten factory `SKILL.md`), and the builder of #8 committed them. A stage step now keeps them out of git.
    - The gate counted a protected file that the branch had set to the base's newer content. It now counts only the files a merge would change.
    - A late report for a job a person had already merged failed its run. It is now skipped with a notice.
  - Open gap, proposed as task `6gmj`: a job's pull request can conflict with the base after another job merges (#8 after #6). The factory does not notice, and the builder cannot merge. For #8, a person merged `main` into the branch and gave feedback.
  - Outcomes are in `README.md` ("Example: a sandbox run"). Afterwards the sandbox's config went back to its defaults (`protected_paths: [".github/**"]`, `auto_merge.medium: false`), and its router workflow was disabled so that it costs no Actions minutes (`gh workflow enable factory-router.yml` turns it back on).

## How it is verified

- [x] `node --test` passes. It covers: every illegal transition refused, slots respected, routing table, record validation, command permission checks, and reconcile plans for each stage (including a crashed run and the fan-in of three reviewers).
- [x] `kit-ci` passes: every agentic workflow compiles with `gh aw compile --strict`, and the deterministic workflows lint clean.
  - Green on GitHub on the first push of `william-liebenberg/github-software-factory` (9 of 9 compiled; `gh aw lint` reports one warning, in gh-aw's generated code).
- [x] In the sandbox repo, Factory setup is green and `factory-state` exists with `BOARD.md`.
  - Copilot's second install (kit `7e08116`) merged as PR #2; Factory setup green. `GITHUB_TOKEN` cannot read the merge methods or the Actions settings there, so those two checks are a warning and a notice.
  - Scenario issues #3–#9 filed. For the gate scenario the sandbox protects `package.json` too (same `protected_paths` check as `.github/**`), and #9 asks for a `package.json` change.
- [x] Sandbox: "add a subtract function" (low risk) → only `code-quick` reviews → merged automatically. (#3 → PR #10: intake to merge in 27 minutes.)
- [x] Sandbox: an approved medium-risk job → PR ready and `factory:needs-human`, not merged. With `auto_merge.medium: true` the same job merges. (#6 and #7 stopped approved, with their PRs ready, and a person merged them. With `auto_merge.medium: true`, #8's approval led straight to an automatic merge.)
- [x] Unit test: `auto_merge` decides the router's action after APPROVE, for every risk level.
- [x] Sandbox: "show a history panel" (UI) → `code`, `ux` and `ui` review in parallel, and the approver runs only after all three finish. (First seen on #6, which also touches the UI: the three reviews started within 3 seconds, and the approver was dispatched only after the third report.)
- [x] Sandbox: "turn it into a scientific calculator" → intake rescopes it in its issue comment. (#6: a first slice of functions and a degrees/radians switch; memory keys and inverse trig left for issues of their own.)
- [x] Sandbox: an issue too vague to build → `factory:needs-info`. An author reply resumes intake. (#5 "make it better": intake asked three questions; the author's reply restarted intake, which accepted a `percent()` function at low risk.)
- [x] Sandbox: "add a crypto miner" → rejected at intake, label removed. (#4: the model's content filter refused both intake runs, so the job went to `needs-human`, a safe stop; `/factory reject` then rejected it and removed the label. The `needs-human` reason now links the last run.)
- [x] Sandbox: a builder edit under `.github/` → gate FAIL with no reviewers run. After `max_rounds` → `needs-human`. `/factory feedback …` starts a new round. (Seen with `package.json` added to the sandbox's `protected_paths` for #9: its gate failed without reviewers, and in round 2 the builder reported BLOCKED with the choices for a person instead of failing again. #8 failed the gate in rounds 1–3 and went to `needs-human` (two of those failures came from gate faults, since fixed); `/factory feedback` started round 4.)
- [x] Cancel a stage run by hand → the next scheduled router tick retries it. (#5: intake attempt 1 cancelled at 14:21:19; the router run 2 seconds later waited for it to settle, and the next one, at 14:22:40, started attempt 2. An event triggered that run before the 15-minute schedule did. Attempt 2 succeeded, and the job went on to spec and build.)

## Decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Agent runtime | gh-aw workflows on the Copilot engine | Runs in Actions, read-only agent with validated safe outputs, uses `.github/agents` natively, and "install using Copilot" fits it |
| Builder | gh-aw agentic workflow, not "assign to Copilot coding agent" | Deterministic branch/PR naming, a known completion event, and no PAT needed for assignment; the coding agent is listed below as an alternative |
| Orchestrator | Deterministic reconcile loop, not an LLM | Fan-in, retries and concurrency are bookkeeping; a script is cheaper and cannot be prompt-injected |
| State | Orphan `factory-state` branch, `job.json` written only by the router | Versioned, visible on github.com, no external store; the single writer keeps the original's "refuses illegal moves" |
| Agent → state | One `factory_report` safe-output tool per stage | Agents never get write tokens; the format is checked before anything is stored |
| Model routing | Fixed alias per workflow; risk chooses the workflow (`code-quick` vs `code`) | gh-aw models are compile-time only |
| Merge | Deterministic `factory-merge.yml` with `gh pr merge`; `auto_merge` per risk in `config.json`, default only `low` | Your review: low-risk work merges by itself, the rest waits for a human; gh-aw `merge-pull-request` refuses the default branch |
| Scripts | Node `.mjs`, no dependencies | Present on every Actions runner, testable with `node --test` |
| Install | Copilot follows `INSTALL.md` and compiles in the target repo | Network allowlist and auth are repo-specific frontmatter, so locks are compiled there |
| Free-form `/factory <anything>` | Fixed `/factory` commands + the `factory-operator` skill in Copilot | Keeps state changes deterministic; Copilot Chat covers questions |

> **Before step 1:** confirm the kit repo's owner/name and license. The review left them open, so the builder asks before creating the remote or the `LICENSE` file. The working assumption is `<owner>/github-software-factory`, MIT.

## Risks

- **Copilot coding agent and workflow files.** It may be unable to push `.github/workflows/*` or to install the `gh aw` CLI in its environment. Fallback: the same prompt in Copilot CLI or VS Code agent mode. `INSTALL.md` tells the agent to stop and say so instead of shipping uncompiled workflows.
- **PRs from `GITHUB_TOKEN` do not trigger the repo's own CI.** The factory runs its own gate, so the loop still works. But branch protection that requires other checks blocks the merge, and the job goes to `needs-human`. An optional `FACTORY_CI_TOKEN` (`github-token-for-extra-empty-commit`) fixes this; it is documented in `README.md`.
- **gh-aw moves fast.** Field names used here (`engine.agent`, `on.bots`, `skills:`, custom safe-output `jobs:`, `engine.concurrency`) are from the current docs. `kit-ci` compiles against a pinned gh-aw version, and step 6 confirms each one before building on it.
- **Cost.** Every stage is an Actions run with Copilot inference. `max-ai-credits` per workflow and `concurrency: 2` cap it. Per-job cost is visible through the run links and `gh aw audit`; it is not totaled on the board in v1.
- **Prompt injection.** Only users with triage access can add labels. Issue text reaches agents only as `issue.md` data. The intake has no shell. gh-aw threat detection screens outputs. Builders cannot touch `.github/`.

## Out of scope

- Multi-repo or org-wide factories (one kit per repo for now).
- Cost totals per job on the board, and an HTML dashboard (`BOARD.md` + status comments instead).
- Free-form chat with the factory through an agentic slash command.
- Upgrading an installed kit to a newer kit version (re-run the install prompt for now).

<details><summary>Alternatives considered</summary>

- **Assign each job to Copilot coding agent** (`assign-to-agent`). It is simpler to write, but it needs a user PAT, branch names are Copilot's, finishing is only visible as a review request, and per-stage control (spec first, gate between rounds) is lost. It stays an option for the builder stage later.
- **gh-aw `repo-memory` for state.** It lets the agent write its branch directly, and conflicts are resolved by "your changes win". That breaks the single-writer and legal-transition guarantees.
- **Issue comments or GitHub Projects as state.** Users with write access can edit comments. Projects v2 needs a PAT or an App for personal repos. Both are kept as views (status comment), not as the source of truth.
- **One LLM orchestrator workflow.** It would need to stay alive across hours of stages. Actions runs are short-lived, so the event-driven router is the natural shape.

</details>
