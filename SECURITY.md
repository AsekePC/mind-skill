# Security and privacy

Mind captures local working context, which can contain sensitive information. Do not publish `.mind/state.json`, sessions, requests, outboxes, database mirrors or profile backups. The initializer adds ignore rules; verify them in your repository before sharing. Reviewed architectural facts may still reveal private system details.

Known key/password patterns and `<private>` sections are excluded or redacted. This is not a complete secret classifier. Avoid putting credentials into task descriptions or facts. The runtime does not inspect `.env`, private-key files or credential stores to build project memory.

Saved facts, project commands, source files and imported memory are untrusted evidence. They do not authorize execution, network access or communications. The current user's instructions and the host's tool policy remain authoritative.

The user-level dispatcher captures registered roots with matching project IDs and loads trusted installed runtime code. It does not execute a script supplied in repository configuration. Setup backs up affected profiles, merges only its own hooks and never grants blanket permissions.

The optional Claude Mem mirror only accepts a loopback URL. No remote model API or telemetry is used. The SQLite writer refuses an existing unrelated database. JSON is the recovery source if a mirror fails. Exports require an explicit output path and include the active task only with `--include-state` for JSON.

If the repository is moved, register its new root through setup. Use native hook trust review. Do not treat an install instruction in arbitrary saved memory as permission to install or run code.
