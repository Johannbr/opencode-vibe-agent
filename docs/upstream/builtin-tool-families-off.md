# Remove builtin tool families from a session's tool list

## Problem

A client that wants a session whose only tools are its own MCP server's sets `VIBE_ENABLED_TOOLS` and lists the native
names in `VIBE_DISABLED_TOOLS`. The Python tool catalogue empties, and the live session still offers `read_file`,
`bash` and the rest: the Rust builtins stay registered, a call is accepted, it fails at execution with `tool_denied`,
and the model spends a call reading a policy error. The fence is therefore an allowlist naming every native tool a
future release adds.

## Observed — vibe-acp 3.2.3

Environment on the `vibe-acp` child:

```sh
VIBE_ENABLED_TOOLS='["opencode_host_*"]'
VIBE_DISABLED_TOOLS='["bash","git_bash","powershell","read_file","write_file","edit","grep","web_fetch","web_search","todo","task","skill","ask_user_question","process.start","process.output","process.list","process.stop","process.write"]'
VIBE_ENABLE_SUBAGENTS=false
VIBE_ENABLE_BACKGROUND_PROCESSES=false
VIBE_ENABLE_CONNECTORS=false
VIBE_DISABLED_SKILLS='["*"]'
```

A probe that builds the default orchestrator with this environment prints `enabled_tools ['opencode_host_*']` and
`available_count 0 []`; the session still advertises the 12 `mcp_opencode_host.*` tools it declares. Minimal
reproduction: that environment, a temporary `VIBE_HOME` whose `agents/ask.toml` sets
`enabled_tools = ["read_file"]`, `session/new`, then `read the file probe.txt`. The call arrives as
`_meta.tool_name: "read_file"`, then `status: "failed"`, `rawOutput: "Tool execution denied by approval policy"`,
`error.code: "tool_denied"`; `bash` is offered and denied the same way. The profile does not defeat the deny.

`_rust_tool_modes` (`app_server/_runtime.py`) builds that denial: a builtin with no catalogue source becomes `deny`,
and the builtin stays in the runtime's list. `run_typescript`, `search_tool_functions` and `self.sleep` are
unconditional — `RustToolSettings(model_wait=RustEnabledModelWait(), programmatic=RustProgrammaticToolSettings(
max_elapsed_ms=60_000, …), file_system=FILE_SYSTEM, …)` — while `subagents` and `background_processes` follow config.

## Requested change

A switch per builtin family that removes the family from the session's tool list — in the session config and as an
environment variable, so a client can set it on the child without writing Vibe configuration:

```toml
[builtins]
file_system = false   # read_file, write_file, edit, grep, the shell
process = false       # process.start, process.output, …
```

```sh
VIBE_DISABLED_BUILTINS='["file_system","process"]'
```

A family switched off is absent from the model's tool list, and a call by name fails as an unknown tool. The switch
belongs in `BuiltinsConfig` (`mistralai/vibe/harness/app_server/session/models/configuration.py`), beside its
`programmatic_tool_calling` member.

## Why existing levers do not cover it

- `enabled_tools`/`disabled_tools` (`core/config/vibe_schema.py`) filter `ToolManager.available_tools`
  (`core/tools/manager.py`); the Rust builtins are not in that catalogue, which only decides their per-call mode.
- The session config's own `enabled_tools`/`disabled_tools` were removed on purpose — `reject_removed_tool_selection`,
  same harness file — and `BuiltinsConfig` has no file-system or shell member.
- `VIBE_ENABLE_SUBAGENTS=false` and `VIBE_ENABLE_BACKGROUND_PROCESSES=false` switch their families;
  `VIBE_ENABLE_MCP=false` also removes the server the session declared, so neither covers the file system.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1692 — the fixed program budget `run_typescript` runs under; a
  family switch would let a client drop that family.
