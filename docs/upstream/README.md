# Upstream issue drafts

Drafts for [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe), written from this plugin's side of ACP:
a client that runs `vibe-acp` and declares one stdio MCP server, `opencode-host`, over `session/new`. None of the five
has been filed.

| Draft | Ask |
| --- | --- |
| [effective-tools-meta.md](effective-tools-meta.md) | `session/new` reports the effective tool names in `_meta.effective_tools`, so a client can refuse a session whose native tools came back |
| [acp-mcp-model-access.md](acp-mcp-model-access.md) | an ACP-declared stdio server can ask for `model_access: "direct"`, which puts its tools in the model's direct list |
| [builtin-tool-families-off.md](builtin-tool-families-off.md) | builtin tool families can be removed from a session's tool list |
| [session-mcp-servers-only.md](session-mcp-servers-only.md) | a session can run only the MCP servers it declares, so the user's own are neither started nor reported |
| [compaction-event.md](compaction-event.md) | the compaction checkpoint is documented and kept as a stable contract, so a client knows when to re-send instructions in the user turn |

Everything is observed against `vibe-acp` 3.2.3, except the allowlist-fence reproduction in
[acp-mcp-model-access.md](acp-mcp-model-access.md), which holds on 3.2.3 and 3.2.4. Paths are relative to its installed
`vibe` package, except the harness models (`mistralai/vibe/harness/…`) and the ACP SDK (`acp/schema.py`, from
`agent_client_protocol` 1.0.0). The fixed program budget `run_typescript` runs under is
[mistralai/mistral-vibe#1692](https://github.com/mistralai/mistral-vibe/issues/1692); a bridged call is bounded by the
session MCP server's `tool_timeout_sec`, 60 s by default (`core/config/models.py:406-408`), and a call made from inside
a program is also bounded by the program's elapsed budget, 60 s by default
(`mistralai/vibe/harness/runtime/session/programs.py:5`, applied at
`.../harness/runtime/capabilities/execution.py:122,129`). The harness source model's 300 s `tool_timeout_seconds`
default (`.../harness/runtime/capabilities/models.py:61`) is not the bound this server runs under: the app server
supplies the session's value (`app_server/_unified_harness_backend_adapter.py:31751`).
