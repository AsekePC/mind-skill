# Interfaces and limits

The same local files are readable by any file-capable agent. The CLI requires Node 20+. Optional SQLite needs Node 22.13+ with `node:sqlite` support. Mind has no runtime npm dependencies.

First-time hook setup requires the published package or a trusted source checkout. A project-local skill can reuse an already active matching user-level runtime.

Lifecycle adapters target Codex, Claude Code, WorkBuddy and Antigravity. Installation is explicit, user-scoped, backed up and idempotent. A shared dispatcher runs only trusted installed runtime code and only captures registered project roots. It does not execute code named by a repository configuration.

Codex uses SessionStart, UserPromptSubmit, PostToolUse, PreCompact, PostCompact, Stop and SessionEnd. PostCompact invalidates delivery; the next supported context event restores the task. Claude Code and WorkBuddy use their supported startup/prompt/tool/precompact/stop events. Antigravity uses its native injectSteps shape. Its space-containing dispatcher path is reported as unsupported rather than silently installed. Other agents have AGENTS.md, Claude/Gemini/CodeBuddy entry files, Cursor/Copilot pointers and the CLI/MCP fallback. File access alone does not provide lifecycle events.

The stdio MCP server exposes five tools: compact context, selected read, search, checkpoint and durable fact. It supports legacy 2024/2025 initialization and modern 2026-07-28 per-request metadata. Protocol support is tested at the wire level; it does not imply every client version has been tested. Configure the client with the object from `mcp-config`. MCP discovery does not itself guarantee automatic saving on each turn.

Architecture/stack facts live in `.mind/project.json`; the active task lives in `.mind/state.json`. Full details stay on disk, while injected context has a character cap. Requests are bounded and redacted; an oversized request is marked as truncated. The original chat remains the source for omitted request text. Full architectural details should be curated as facts, not squeezed into the startup packet.

Private state and session data are ignored by Git. Project facts and config may be versioned after review. Switching models on one workspace reuses local state. A different computer needs the reviewed project files plus an explicit working-state export/import, or shared storage; Git does not transfer ignored files automatically.

SQLite is an optional local mirror. JSON files remain the recovery source if the mirror is busy or unavailable. Exported JSON is database-neutral data that another system can ingest; no arbitrary remote database is contacted. The optional Claude Mem mirror uses a loopback-only manual save endpoint, queues offline deliveries and does not ask a model to summarize.
