# Report the effective tool names in `session/new`'s `_meta`

## Problem

An ACP client that runs `vibe-acp` and declares one stdio MCP server (`opencode-host`) cannot learn, before the first
prompt, which native tools the session will offer the model. `VIBE_ENABLED_TOOLS` and `VIBE_DISABLED_TOOLS` narrow the
catalogue, but layers above them — an agent profile, an enforced org/admin config — can put native tools back, and the
client only finds out when one arrives as a `tool_call` at `status: "in_progress"`, after the call has started. For
`write_file` or `bash` the side effect can land first; given the set up front, the client refuses the session.

## Observed — vibe-acp 3.2.3

`session/new` returns `field_meta` from `_trust_meta` (`acp/agent.py`), which carries only `workspace_trust`:

```json
{"sessionId": "…", "modes": {…}, "configOptions": […],
 "_meta": {"workspace_trust": {"status": "…", "details": null}}}
```

`_load_session` and `_resume_session` in the same file return the same `field_meta`. The extension methods (`auth/*`,
`config/schema`, `session/set_title`, `loops/*`, `session/delete`, `trust/*`, `rewind/*`, `review/*`, `connectors/*`,
`identity/*`, `logLevel/*`, `voice/*`) include none that reads tools.

Minimal reproduction:

1. `session/new` with a `cwd` and one `mcpServers` entry (stdio; any server with one tool).
2. Read `_meta` in the response: only `workspace_trust` is there.
3. Prompt "read the file probe.txt" in a home where native tools are enabled. The native call arrives as
   `{"sessionUpdate": "tool_call", "status": "in_progress", "_meta": {"tool_name": "read_file"}}` with no
   `session/request_permission` before it.

## Requested change

Add the effective tool names to the `_meta` of the `session/new`, `session/load` and `session/resume` responses:

```json
{"sessionId": "…", "modes": {…}, "configOptions": […],
 "_meta": {"workspace_trust": {…},
           "effective_tools": ["read_file", "write_file", "edit", "bash", "grep", "search_tool_functions",
                               "run_typescript", "mcp_opencode_host.shell"]}}
```

Names as the model calls them: builtins and runtime tools bare, declared MCP tools qualified. One flat list is enough;
a client matches the names it knows and ignores the rest. It has to be read after the agent profile, session options
and enforced config resolve. The app server computes the catalogue half already: `build_unified_runtime_snapshot`
(`app_server/_runtime.py`) emits one `ToolSummary` (`app_server/models.py`) per catalogue name. The ACP projection, and
the names the session's declared MCP servers add, are what is missing.

## Why existing levers do not cover it

- `config/schema` returns a schema, not values, and `_meta.workspace_trust` is the only session fact in the response.
- No extension method reads tools. `config/effective/read` exists on the app server (`app_server/protocol.py`), and a
  separate `vibe-app-server` process would open its own session: its native set should match, since ACP-declared
  servers only add tools, but we have not tested that.
- The first `tool_call` update is the earliest signal a client has, and it describes a call that already started.
- `VIBE_DISABLED_TOOLS` is version-keyed: a native name a later release adds is in nobody's list.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1692 — the fixed program budget behind `run_typescript`, one of the
  runtime tools this would make visible.
