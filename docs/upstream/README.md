# Upstream issue drafts

Drafts for [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe), written from this plugin's side of ACP:
a client that runs `vibe-acp` and declares one stdio MCP server, `opencode-host`, over `session/new`. None of the three
has been filed.

| Draft | Ask |
| --- | --- |
| [effective-tools-meta.md](effective-tools-meta.md) | `session/new` reports the effective tool names in `_meta.effective_tools`, so a client can refuse a session whose native tools came back |
| [acp-mcp-model-access.md](acp-mcp-model-access.md) | an ACP-declared stdio server can ask for `model_access: "direct"`, which puts its tools in the model's direct list |
| [builtin-tool-families-off.md](builtin-tool-families-off.md) | builtin tool families can be removed from a session's tool list |

Everything is observed against `vibe-acp` 3.2.3. Paths are relative to its installed `vibe` package, except the harness
models (`mistralai/vibe/harness/…`) and the ACP SDK (`acp/schema.py`, from `agent_client_protocol` 1.0.0). The fixed
program budget `run_typescript` runs under is
[mistralai/mistral-vibe#1692](https://github.com/mistralai/mistral-vibe/issues/1692); a bridged direct call is bounded
by the session's `tool_timeout_sec`, default 60.0 (`core/config/models.py`).
