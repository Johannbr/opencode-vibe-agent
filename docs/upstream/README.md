# Upstream issue drafts

Drafts for [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe), written from this plugin's side of ACP:
a client that runs `vibe-acp` and declares one stdio MCP server, `opencode-host`, over `session/new`. None of the three
has been filed.

| Draft | Ask |
| --- | --- |
| [effective-tools-meta.md](effective-tools-meta.md) | `session/new` reports the effective tool names in `_meta.effective_tools`, so a client can refuse a session whose native tools came back |
| [acp-mcp-model-access.md](acp-mcp-model-access.md) | an ACP-declared stdio server can ask for `model_access: "direct"` instead of being deferred behind `search_tool_functions` |
| [builtin-tool-families-off.md](builtin-tool-families-off.md) | builtin tool families can be removed from the session's tool list, not only denied per call |

References are to `vibe-acp` 3.2.3 and ACP schema 1.23.0. The fixed bound that limits every bridged call is tracked
separately in [mistralai/mistral-vibe#1692](https://github.com/mistralai/mistral-vibe/issues/1692).
