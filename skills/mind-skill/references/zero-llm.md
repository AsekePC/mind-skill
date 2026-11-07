# Claude Mem without background model calls

This profile was verified with Claude Mem 15.12. Older versions may ignore unknown settings; check the installed version before claiming that background capture is off.

`claude-mem` previews the profile; `claude-mem --apply` backs up and merges the user settings. Apply only when the user requests this optimization. Restart the installed Claude Mem worker afterwards. This is a user-level setting, not a per-project promise.

The profile sets `CLAUDE_MEM_OBSERVER_ENABLED=false`, which in Claude Mem 15.12 stops new observation and session-summary model calls. It sets `CLAUDE_MEM_WORK_VIEW_AGENT=off` to stop My Work agent refresh and disables media inference and semantic auto-injection. Existing memories, search, providers and keys are preserved. Already queued or in-flight work is not retroactively free.

Mind saves compact checkpoints deterministically to local files. With the optional mirror enabled, it sends completed checkpoints through `/api/memory/save`; this manual path does not need the observer. Native auto-capture is deliberately off: the Mind lifecycle adapters provide the replacement. A host without an adapter must use the skill/CLI/MCP checkpoint tool.

The script never disables the memory database, deletes memories, selects another account or changes provider/model credentials. `flush` retries an offline mirror while local state remains usable. Hooks fail open rather than blocking the user's task when memory is unavailable.

Sources:

- https://github.com/thedotmack/claude-mem/blob/main/docs/public/configuration.mdx
- https://learn.chatgpt.com/docs/hooks

These settings stop the named memory features. They do not stop model usage initiated by the user, another plugin or another machine.
