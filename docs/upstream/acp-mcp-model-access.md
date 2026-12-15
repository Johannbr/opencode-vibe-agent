# Let an ACP-declared MCP server ask for direct tool exposure

## Problem

A client that declares a stdio MCP server in `session/new` gets its tools deferred: Vibe qualifies them
(`mcp_opencode_host.*`), keeps them out of the model's direct tool list, and the model reaches them through the native
`search_tool_functions` or by already knowing an exact qualified name. The client has no way to ask for the other
outcome. Each discovery costs an extra tool round-trip inside the turn, plus the tokens of the returned catalogue. A
client that wants the native tools gone cannot also forbid `search_tool_functions` without cutting the route to its
own tools.

## Observed — vibe-acp 3.2.3

ACP's `McpServerStdio` carries `name`, `command`, `args`, `env` and `_meta` (`acp/schema.py`, generated for
`agent_client_protocol` 1.0.0, which records `schema-v1.23.0` in its header). `_project_acp_mcp_servers` in
`acp/agent.py` keeps the first four and drops `_meta`; `SessionMCPStdioServer` (`app_server/protocol.py`) holds
`transport`, `name`, `command`, `args`, `env`, `cwd`. The session's servers reach the core config as `MCPStdio`
(`core/config/models.py`), which has no `model_access`.

The field exists two layers down: `McpStdioSourceConfiguration.model_access` is `ToolModelAccess`
(`Literal['direct', 'programmatic', 'both']`), default `'programmatic'`, in
`mistralai/vibe/harness/app_server/session/models/configuration.py`, and `AgentConfig.validate_builtins` in the same
file names `'direct'` or `'both'` as the way to keep an MCP source when `builtins.programmatic_tool_calling` is off. A
server declared over ACP has neither route.

Minimal reproduction: `session/new` with
`mcpServers: [{"name": "opencode-host", "command": "bun", "args": ["/…/bridge.mjs"], "env": []}]`, then a prompt that
needs one of its tools. The tool is absent from the model's direct list; `search_tool_functions` lists it; a call by
its exact `mcp_opencode_host.<tool>` name runs.

## Requested change

Read `model_access` from the declared server's `_meta` and carry it into the session's MCP source:

```json
{"name": "opencode-host", "command": "bun", "args": ["/…/bridge.mjs"], "env": [],
 "_meta": {"model_access": "direct"}}
```

`_meta` is the route that needs no ACP schema change, and clients that do not set it keep today's behaviour. Absent or
unknown values stay `programmatic`. The value has to survive `_project_acp_mcp_servers` → `SessionMCPStdioServer` →
`MCPStdio` → `McpStdioSourceConfiguration`; the first three carry nothing for it today. If `_meta` has to stay
reserved to ACP itself, a `model_access` field on `McpServerStdio` and on `SessionMCPStdioServer` gives the same
result at the cost of an ACP schema change.

## Why existing levers do not cover it

- `SessionMCPStdioServer` has no such field, `_project_acp_mcp_servers` drops `_meta`, and core `MCPStdio` has none.
- `[mcp_servers]` in a config file is a value the client does not write, and it does not describe a server declared on
  the ACP session.
- An agent profile's MCP sources can set `model_access`, but that starts a server of the profile's own; it cannot
  describe the one the client declared.
- A prompt that names the tools works around it, but it costs context on every turn and depends on the model keeping
  the names.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1692 — the fixed 60 s program budget behind `run_typescript`; direct
  exposure keeps a declared server's tools on the MCP call path that budget does not govern.
