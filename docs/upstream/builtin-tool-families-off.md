# Remove builtin tool families from a session, instead of denying each call

## Problem

A client that wants a session whose only tools are its own MCP server's sets `VIBE_ENABLED_TOOLS` and lists the native
names in `VIBE_DISABLED_TOOLS`. The Python tool catalogue empties, and the live session still offers `read_file`,
`bash` and the rest: the Rust builtins stay registered, a call is accepted, it fails at execution with `tool_denied`,
and the model has spent a request. The deny follows the catalogue, so the fence is an allowlist naming every native
tool a future release adds.

## Observed — vibe-acp 3.2.3

Environment on the `vibe-acp` child:

```sh
VIBE_ENABLED_TOOLS='["opencode_host_*"]'
VIBE_DISABLED_TOOLS='["bash","git_bash","powershell","read_file","write_file","edit","grep","web_fetch","web_search","todo","task","skill","ask_user_question"]'
VIBE_ENABLE_SUBAGENTS=false
VIBE_ENABLE_BACKGROUND_PROCESSES=false
```

A probe that builds the default orchestrator with this environment prints `enabled_tools ['opencode_host_*']` and
`available_count 0 []`. In a live session, a prompt naming `read_file` produces `_meta.tool_name: "read_file"`, then
`status: "failed"`, `rawOutput: "Tool execution denied by approval policy"` and `error.code: "tool_denied"`.

`_rust_tool_modes` (`vibe/app_server/_runtime.py`) builds that denial: a builtin with no catalogue source becomes
`deny`, and the builtin stays in the runtime's list. `run_typescript`, `search_tool_functions` and `self.sleep` are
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

The families should follow what the runtime already groups: file system, process, skills, subagents. A family
switched off is absent from the model's tool list, and a call by name fails as an unknown tool rather than as
`tool_denied`. `builtins.programmatic_tool_calling` is the existing precedent for a switch both runtimes honour.

## Why existing levers do not cover it

- `enabled_tools`/`disabled_tools` filter `ToolManager.available_tools` (`vibe/core/tools/manager.py`); the Rust
  builtins are not in that catalogue, and their only consumer is the per-call mode.
- The session config's own `enabled_tools`/`disabled_tools` were removed on purpose — `reject_removed_tool_selection`
  points at `builtins` and the MCP configuration — and `BuiltinsConfig` has no file-system or shell member to set.
- `VIBE_ENABLE_SUBAGENTS=false` and `VIBE_ENABLE_BACKGROUND_PROCESSES=false` switch their families;
  `VIBE_ENABLE_MCP=false` also removes the server the session declared, so neither covers the file system.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1692 — `run_typescript`'s `max_elapsed_ms=60_000` is the budget that
  issue covers; with a family switch a client could drop the programmatic family rather than fence around the bound.
