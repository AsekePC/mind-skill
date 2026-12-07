# Mind Skill

Keep a project's task, architecture, stack and decisions available when switching coding agents or models.

Mind stores detailed project facts on disk and restores a small handoff when work resumes. It uses no background LLM, model API key or runtime npm dependency. Claude Mem and SQLite are optional mirrors.

[Русская инструкция](README.ru.md) · [Agent skill](skills/mind-skill/SKILL.md) · [Compatibility](skills/mind-skill/references/compatibility.md)

## Start

Requirements: Node 20+ for file memory; Node 22.13+ for optional built-in SQLite.

For a project with existing skills, start with Mind's project installer from the project directory. It checks the installed copy and preserves local edits.

```sh
npx --yes --package github:AsekePC/mind-skill mind-skill init --agents all
```

The output lists the proposed host hooks. Add `--apply` to install them after review. A pristine managed skill upgrades with a backup under `.mind/backups/skills/`. An edited or unrecognized copy stays in place. Linked instruction files are listed under `entryFiles.preserved`.

For installation through the external skills manager on a fresh project:

```sh
npx skills add AsekePC/mind-skill --skill mind-skill -y
```

Ask your agent: **“Use Mind Skill to set up memory for this repository, inspect its actual architecture and preserve my current task and next step.”**

The CLI also runs directly from GitHub without an npm-registry release:

```sh
npx --yes --package github:AsekePC/mind-skill mind-skill init --agents all --apply
```

`init` indexes declared technologies, writes small agent entry points and installs the skill locally. Hook setup previews by default; `--apply` merges adapters for detected agents with backups. Review native hook trust and start a fresh session. It never grants blanket tool permission or changes accounts.

For a source checkout:

```sh
git clone https://github.com/AsekePC/mind-skill.git
node /path/to/mind-skill/bin/mind.cjs init --root /path/to/your/project --agents all --apply
```

## What is retained

| Memory | Location | Loading |
|---|---|---|
| Current objective, verified progress, next action, blockers | `.mind/state.json` | Compact handoff at startup and after compaction |
| Architecture boundaries, stack, database choices and constraints | `.mind/project.json` | Selected facts on request |
| Manifest evidence and source hashes | Project facts | Staleness checked by selected reads or doctor |
| Recent changes and checkpoints | `.mind/events.jsonl` | Bounded journal reads |
| Optional local database mirror | `.mind/memory.sqlite` | Local SQL/JSON access |

Manifest scanning identifies declared technologies and entry paths. The working agent maps actual module boundaries and data flow once, then records source-backed facts. A scanner cannot infer every architectural decision from a package file.

```mermaid
flowchart LR
    A[Agent lifecycle or checkpoint tool] --> B[Local task and durable facts]
    B --> C[Compact handoff]
    C --> D[Next agent or model]
    D --> E[Read selected architecture or stack]
    B --> F[Optional SQLite mirror]
    B --> G[Optional manual Claude Mem save]
```

The default handoff cap is **1,800 characters**, not tokens. Unchanged context is not injected on every request. Startup, compaction and another agent's changes refresh it; twelve requests trigger a small reminder. Full architectural facts are retained independently of this cap. Fact reads can be paginated through MCP.

## Context menu

The terminal menu and selected sections work without a model:

```sh
mind-skill menu
mind-skill context
mind-skill read --section architecture
mind-skill read --section stack
mind-skill read --section map
mind-skill search persistence
mind-skill read --id persistence-boundary
```

After initialization, the bundled CLI is also available as `node .agents/skills/mind-skill/scripts/mind.cjs`.

The short `mind-skill` command in these examples assumes a reusable CLI installation: `npm install --global github:AsekePC/mind-skill`. Skill-only users can use the bundled Node path; npx users can prefix commands with the same `npx --package` invocation.

## Recall and fact corrections

Default search ranks IDs, titles, source paths and detail terms. It handles Cyrillic and compound identifiers, and keeps a reusable index in a running MCP process. The handoff includes architecture IDs for selected reading. Declared stack versions appear only while their recorded sources match. Ordinary tool-read events can run without opening the fact archive.

To correct an existing ID, read it with `read --id` or `mind_read`, verify the evidence and pass its returned `factHash` as `expectedFactHash` in the next `remember` call. Include the rechecked source paths when their contents change. Omitting `sources` retains the previous evidence hashes. Concurrent edits produce a conflict. Repeating the same fact or scanning an unchanged project preserves its revision. Import keeps destination-only facts and rejects conflicting curated records before changing working state.

For paraphrases, hybrid mode combines keyword matches with an on-device encoder. Use the default all-MiniLM-L6-v2 profile for English or choose multilingual-e5-small for questions and records in different languages. Configure the host that launches the CLI or MCP server.

| Setting | Required local asset |
|---|---|
| `MIND_SEMANTIC_PYTHON` | Absolute path to a Python interpreter with `numpy`, `onnxruntime` and `tokenizers` installed |
| `MIND_SEMANTIC_MODEL` | Absolute path to the selected local model directory containing `model.onnx` and `tokenizer.json` |
| `MIND_SEMANTIC_PROFILE` | Optional. Set to `multilingual-e5-small` when using the E5 assets |

Run `mind-skill search --semantic "description of a remembered decision"` or call `mind_search` with `{"query":"description of a remembered decision","semantic":true}`. The first query builds local vectors. A running MCP server reuses its encoder while active, and later processes reuse the on-disk vectors. MiniLM reads up to 256 model tokens per record, E5 up to 512. See [offline model setup](skills/mind-skill/references/semantic.md) for the pinned E5 files and checksums. Keyword search covers full detail. The default path works with Node alone. The [matched CloudMem benchmark](benchmarks/recall/README.md) covers accuracy, first-use and warm costs.

## Automatic saving

Adapters target Codex, Claude Code, WorkBuddy and Antigravity. The trusted user-level dispatcher captures only registered projects and never runs code named by repository data. Existing hooks and instructions survive installation. Antigravity paths containing spaces are explicitly reported as unsupported; file/CLI/MCP access remains available.

For agents without supported lifecycle hooks, the skill directs the agent to save a checkpoint at meaningful milestones. Five stdio MCP tools expose compact context, selected read, search, checkpoint and durable facts. Generate client configuration with:

```sh
mind-skill mcp-config
```

MCP supports legacy 2024/2025 initialization and modern 2026-07-28 metadata. An MCP connection exposes tools; it does not force the client to save every turn. A chat without file or tool access needs an integration before it can use this memory.

Checkpoint JSON is supplied on stdin. The agent records an observed result and a real next action, optionally with `expectedRevision` to reject stale writes:

```json
{
  "objective": "Implement keyboard navigation",
  "summary": "Arrow navigation passes the focused checks",
  "nextStep": "Verify Escape restores map focus",
  "checks": ["node --test test/focus.test.cjs: exit 0"],
  "status": "checkpoint"
}
```

Architectural facts use stable IDs, a category, title, full detail and relative source paths. `scan` refreshes manifest-owned facts without replacing curated architecture.

## Claude Mem without an observer bill

```sh
mind-skill claude-mem
mind-skill claude-mem --apply
```

This previews/applies a backed-up **user-level** profile. It disables new observer and session-summary model calls, My Work agent refresh, media inference and redundant context injection. Existing memories, historical search and provider credentials stay available. Restart the installed Claude Mem worker afterwards. Already queued or in-flight calls are not retroactively free.

Enable checkpoint mirroring when initializing a project:

```sh
mind-skill init --claude-mem
mind-skill flush
```

Mind uses the local manual-save API, which does not need the observer. Offline saves remain queued while task state stays available locally. Read [the zero-LLM profile](skills/mind-skill/references/zero-llm.md) for the precise boundary.

## Database and machine transfer

```sh
mind-skill init --sqlite
mind-skill export --format json --output project-memory.json --include-state
mind-skill export --format sqlite --output project-memory.sqlite
mind-skill import --input project-memory.json
```

JSON is database-neutral data for another system to ingest. SQLite is a local mirror; the file source survives mirror failure. Remote PostgreSQL/MySQL services are not automatically connected. An import must match the initialized project's identity. A clone needs the reviewed `.mind/config.json` for this identity, then an explicit working-state export/import or shared storage. Ignored task files do not travel through Git automatically.

Private working state, sessions, outboxes and backups are ignored by Git. Review project facts before sharing them. The repository contains only reusable source, tests and documentation, with no author's project history or credentials.

## Verify

```sh
node scripts/test.cjs
node scripts/check.cjs
mind-skill doctor --online
```

Tests cover agent changes, compaction, full fact retention, stale writes, source changes, offline mirroring, SQLite, portable installation and both MCP protocol eras. Runtime support and real-host testing are listed in [verification](docs/VERIFICATION.md). Memory reduces repeated context and makes work recoverable; it cannot guarantee that a model never overlooks a detail.

MIT license. No telemetry or remote model call is made by Mind. The optional memory mirror is restricted to loopback.
