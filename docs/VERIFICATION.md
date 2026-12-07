# Verification

## 0.2.0 local acceptance

Linux and Node 24.22.3 passed all 75 tests with SQLite and both optional local encoders, MiniLM and multilingual E5. See the current Actions run for platform results. Project-only and user-level installation, conflicting updates, import, stale hook replies, private turns across compaction, linked destinations, SQLite journal recovery and cross-process vector reuse have dedicated regression cases.

[The retrieval experiment](../benchmarks/recall/README.md) compares the previous and current Mind implementation with a pinned CloudMem revision via their native MCP servers.

A separate synthetic longevity check saved 1,000 source-backed facts and 1,000 checkpoint revisions across 100 tasks. A fresh CLI process recovered the current next step, sampled facts and archived tasks. The journal contained 2,000 events. The handoff used 409 characters. Reproduce with `node benchmarks/long-run.cjs`.

Two independent agents also handed off a disposable telecom ticketing task through the project CLI with separate temporary homes. The second agent recovered the objective and next action, observed stale source evidence after moving retry policy from the queue to the gateway, and resubmitted the checked paths. All three reported hashes matched the files, and all three behavior tests passed. This exercise used the CLI without native host hooks.

In a fixture with 2,500 facts and a 5,085,454-byte project archive, 100 consecutive read-tool hooks reopened the fact archive 200 times at `99eaa85` and zero times with 0.2.0. This measures the default file store after the initial handoff. Reproduce with `node benchmarks/handoff.cjs /path/to/checkout`. The initial handoff, explicit fact reads and data-changing events have different costs.

## Earlier 0.1.0 baseline

Local release preparation used Windows, Node 24.20.0 and Claude Mem 15.12.0. No real user project history is part of this repository.

## Automated coverage

The local Windows/Node 24 run passed 46 tests. The source/skill validation passed with no runtime npm dependencies.

The Node test suite checks:

- full architectural fact retention beyond the startup budget;
- declared stack and source-hash evidence, including stale source detection;
- manifest refresh without losing curated architecture;
- concurrent writes, stale revision rejection and invalid checkpoint types;
- old-task and same-task stale replies without overwriting newer progress;
- cross-agent startup, changed next steps, compaction and twelve-request reminders;
- private turns, redaction, child-agent exclusion and project isolation;
- existing instructions and hooks retained across repeated installs;
- a trusted dispatcher limited to registered roots;
- relocated skill execution with a space-containing path and a directory alias;
- zero-LLM profile preservation of providers and unrelated settings;
- offline Claude Mem queue and idempotent successful delivery receipts;
- optional SQLite mirror and JSON working-state transfer;
- legacy and modern MCP negotiation, selected reads, pagination and stdio framing.

Run `npm test` and `npm run check` to reproduce. The GitHub Actions workflow tests Node 20/22/24 on Linux, Windows and macOS. Node 20 skips native SQLite cases. A configured matrix is not evidence of a passed run; see the repository's Actions results for each commit.

Installation from the public GitHub source was checked through both `npx skills add` and the GitHub-package CLI. The copied skill ran independently in a disposable project. An npm-packed install also passed initialization and doctor checks.

## Real Codex run

Codex CLI/app-server 0.154.0 used the account's available `gpt-5.6-luna` for the explicit test, without changing the global model preference. Normal workspace and hook trust review was used.

The first prompt asked for project, task, stack and next action without supplying their answers. Codex identified Mind Skill, its publication task and Node-only runtime. After real manual compaction, SessionStart restored the handoff and a short continuation retained the next step. All recorded hook completions succeeded.

The Mind payload was 950 characters in this sample. The immediately following UserPromptSubmit added no duplicate context. Native Claude Mem supplied a separate 127-character header. These are characters, not a tokenizer or billing measurement.

## Real memory save with observer off

The user profile had `CLAUDE_MEM_OBSERVER_ENABLED=false` and `CLAUDE_MEM_WORK_VIEW_AGENT=off`; the installed worker was restarted through its normal command. Existing provider credentials and memories were retained.

During the explicit Codex run, automatic checkpoint mirroring increased stored observations from 27 to 28. Model-generated session summaries stayed at 7. The processing queue was empty before and after. Read-back confirmed a manual Mind checkpoint while the observer was disabled.

This verifies the manual-save path and foreground restoration with background capture off. It is not a global billing audit: the requested coding model, another plugin, an already-running job or another machine can still use a model.

## Host coverage boundary

Codex has a real-model/compaction test in this release preparation. Claude Code, WorkBuddy and Antigravity have format/adapter tests; their real-model sessions were not re-run for this standalone package. Other agents have file/CLI/MCP entry points. No claim is made that every AI application automatically supports lifecycle hooks.

The runtime uses the repository's registered root and saved project identity. A different machine needs an explicit working-state transfer or shared storage. Full architectural facts remain available for selected retrieval; a model can still overlook a fact, and unrecorded decisions cannot be recovered from a nonexistent memory.
