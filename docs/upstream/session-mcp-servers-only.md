# Keep a session from connecting the user's own MCP servers

## Problem

A client that runs Vibe as a model loop and supplies every tool itself has no way to keep the servers in the user's
`config.toml` from starting. The environment levers keep their **tools** out of the session — `VIBE_ENABLED_TOOLS` with
`VIBE_DISABLED_TOOLS` empties `ToolManager.available_tools` — but every configured server is still resolved, spawned
and connected, and an OAuth login it needs is still asked for. The one switch that stops them,
`VIBE_ENABLE_MCP=false`, marks **every** server disabled, including the one the client's own `session/new` declared,
so a client that depends on that server cannot use it. What is left is a per-session process per configured server, a
connector the session never calls, and a failing server's `MCP server '<name>' failed to connect: …` line printed in
the model's reply.

## Observed — vibe-acp 3.2.3

- `VIBE_ENABLE_MCP=false` with a session-declared stdio server (`q2a`): the session is created, advertises no tools,
  and answers `READY`; the declared server is gone with the rest.
- The `"opencode"`-mode live run (`c1`, all six levers set, `VIBE_ENABLE_MCP` unset): the model's reply carried
  `MCP server 'shadcn' failed to connect: …`. That server is one the user configured, it was started and failed, and
  its tools were excluded only afterwards by `VIBE_ENABLED_TOOLS=["opencode_host_*"]`.
- The ACP declaration is additive and has no "and none of the others" form: it projects
  `transport`, `name`, `command`, `args`, `env`, `cwd` and nothing else (`acp/agent.py:488-533`;
  `SessionMCPStdioServer`, `app_server/protocol.py:380-386`), so a client cannot mark a config-declared server
  disabled either. `config/schema` offers the shape of a config without conveying values (`acp/agent.py:1720-1808`).

## Requested change

A session-level scope for MCP servers, carried on `session/new` as a `_meta` field, with the same scope as an
environment lever for clients that cannot set one:

```json
{ "mcpServers": [ … ], "_meta": { "mcp_servers": "session" } }
```

```sh
VIBE_MCP_SERVERS=session   # session | config | both, default both
```

`"session"` runs the servers that request declared and none of the `config.toml` ones: they are not resolved, not
spawned and not logged, and their tools are absent rather than filtered. `"config"` is today's behaviour without the
declared servers, and `"both"` is the default, so an existing client sees no change. The field belongs beside the
server list on `NewSessionRequest`, and the lever beside the other `VIBE_*` tool switches.

## Why existing levers do not cover it

- `VIBE_ENABLE_MCP=false` is the only MCP switch, and it marks the session-declared server disabled with every other
  one, which is the opposite of what a client that bridges its own tools needs.
- `VIBE_ENABLED_TOOLS` / `VIBE_DISABLED_TOOLS` filter `ToolManager.available_tools` (`core/tools/manager.py`); the
  servers are resolved before that, and a failing one still reports itself to the model.
- `session/new`'s `mcpServers` only adds. There is no field that says "these, not the user's".
- An agent profile or `config.toml` can switch servers off, but a client's session cannot require that, and a client
  that writes the user's Vibe configuration is not a client this project wants to be.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1692 — the fixed program budget `run_typescript` runs under; a
  session-scoped server list would let a client drop the servers that program can reach.
