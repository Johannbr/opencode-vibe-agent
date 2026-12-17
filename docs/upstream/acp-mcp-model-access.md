# Let an ACP-declared MCP server ask for direct tool exposure

## Problem

A client that declares a stdio MCP server in `session/new` gets its tools as catalogue functions, not as tools: Vibe
qualifies them (`mcp_opencode_host.*`), exposes them on the `tools` object a `run_typescript` program awaits, and keeps
them out of the model's direct tool list. A call named after the qualified tool at the top level is refused — Vibe's own
dispatcher answers `unsupported top-level tool "mcp_opencode_host.<tool>"` with `error.code: "invalid_tool_call"` — so
the only route in this version is a TypeScript program, and the client has no way to ask for the other outcome. Each
discovery costs an extra tool round-trip inside the turn, plus the tokens of the returned catalogue, and the program
that wraps every call is bounded by the same `max_elapsed_ms` (60 000) as any other.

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
needs one of its tools. The tool is absent from the model's direct list, `search_tool_functions` lists it for a query
that names the server, and the call that runs is
`await tools.mcp_opencode_host.<tool>({ … })` inside a `run_typescript` program.

## Observed — with the allowlist fence, on 3.2.3 and 3.2.4

A client whose session must run nothing but the declared server's tools sets `VIBE_ENABLED_TOOLS` to that server's
prefix and lists the native names in `VIBE_DISABLED_TOOLS`. Under that fence the declared tools are still catalogue
functions, and the model's own tool list still offers `read_file`, `write_file`, `edit`, `bash`, `skill`,
`run_typescript` and `search_tool_functions`: a call to one of the first five is denied per call (`tool_denied`,
[#1552](https://github.com/mistralai/mistral-vibe/issues/1552)). A top-level call named after a declared tool is refused
above the denylist's gate — `unsupported top-level tool "mcp_opencode_host.skill"` — whichever of the server's tools it names.
`search_tool_functions` does find them under the fence: a query naming the server returns all of them, and a generic
query like `read file` puts Vibe's own denied `file_system.read_file` first and interleaves the rest — `mcp_opencode_host.read`,
`file_system.edit`, `file_system.bash`, `mcp_opencode_host.edit`. The route the client can rely on is the program: a
`run_typescript` call whose `code` awaits `tools.mcp_opencode_host.<tool>(args)` inside an `async function main()`, which
it can only put in a system message or a prompt.

Minimal reproduction: `session/new` with one stdio `mcpServers` entry, and the `vibe-acp` child started with

```sh
VIBE_ENABLED_TOOLS='["opencode_host_*"]'
VIBE_DISABLED_TOOLS='["bash","git_bash","powershell","read_file","write_file","edit","grep","web_fetch","web_search","todo","task","skill","ask_user_question","process.start","process.output","process.list","process.stop","process.write"]'
```

Prompt "read the file probe.txt through the bridge". The tools the request offers are Vibe's builtins; the declared
server's tools are absent from that list; `search_tool_functions` lists them, as above; and the call that runs is
`await tools.mcp_opencode_host.read({ path: "probe.txt" })` inside a `run_typescript` program. A top-level
`mcp_opencode_host.read` call is refused as an unsupported top-level tool, and `read_file` arrives as a `tool_call` with
`_meta.tool_name: "read_file"` and fails with `error.code: "tool_denied"`. Reproduced on `vibe-acp` 3.2.3 and 3.2.4.

The field that would change the outcome is dropped three times on the way down: `_project_acp_mcp_servers`
(`acp/agent.py:488-522`) keeps `name`, `command`, `args`, `env`; `SessionMCPStdioServer`
(`app_server/protocol.py:380-390`) holds `transport`, `name`, `command`, `args`, `env`, `cwd`; and
`McpStdioSourceConfiguration.model_access`
(`app_server/session/models/configuration.py:472-498`) is `'programmatic'` unless something sets it, with `'direct'`
and `'both'` the values that put a source's tools in the model's list.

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

The smaller alternative is enough for a client that only needs the names to work: `direct` is one way to make a declared
server's tools callable, and letting a top-level call to an *allowed* MCP tool run is the other, with the program path
kept for a client that wants it. Either removes the round trip through `run_typescript` and the program budget that
comes with it (#1692).

## Why existing levers do not cover it

- `SessionMCPStdioServer` has no such field, `_project_acp_mcp_servers` drops `_meta`, and core `MCPStdio` has none.
- `[mcp_servers]` in a config file is a value the client does not write, and it does not describe a server declared on
  the ACP session.
- An agent profile's MCP sources can set `model_access`, but that starts a server of the profile's own; it cannot
  describe the one the client declared.
- A prompt that writes out the program form works around it, but it costs context on every turn and depends on the
  model keeping the names.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1552 — the tool filters leave the filesystem builtins in the model's
  tool catalogue, which is what the note above has to name as denied.
- https://github.com/mistralai/mistral-vibe/issues/1692 — the fixed 60 s program budget behind `run_typescript`; direct
  exposure keeps a declared server's tools on the MCP call path that budget does not govern, and today every call to one
  runs inside a program that budget bounds.
