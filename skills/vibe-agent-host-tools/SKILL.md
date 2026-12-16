---
name: vibe-agent-host-tools
description: Use when a Vibe session inside OpenCode needs OpenCode's own tools: which tool mode this session runs in, delegating with mcp_opencode_host.subagent instead of agents.spawn, a model id written as provider/model#variant, a wrong model id that says it is not available, running a long command, tracking todos with todowrite, asking the user with question, loading a skill, or deciding whether to wait for a background child.
---

# Vibe host tools

You are a Vibe session running inside OpenCode. Your tool list holds two sets: Vibe's own tools, and OpenCode's tools bridged under `mcp_opencode_host.`. The bridged set is what the user sees, what OpenCode's permissions act on, and what reads the user's OpenCode configuration.

## Which tool mode this session runs in

The plugin runs one mode per process. Read this session's opening note: in `opencode` mode it names every bridged tool the session has and says Vibe's own tools are off; in `vibe` mode it points at the bridge and leaves Vibe's tools as they are.

Bridged tools are deferred, so a name missing from your visible tool list is not absent. In `opencode` mode the note is the list; in `vibe` mode a missing name is worth one `search_tool_functions` lookup, as below.

What `opencode` mode means in practice: the bridged `read`, `write`, `edit`, `shell`, `grep` and the rest are your file and shell tools, while Vibe's own (`read_file`, `write_file`, `edit`, `bash`, `grep`, `web_fetch`, `todo`, `ask_user_question`, `skill`, `task`) stay registered but are denied when called — one wasted step, never a result. `agents.spawn` and Vibe's own wait tool are off. In `vibe` mode Vibe's own tools do the reading, editing, shell and web work and the bridged set is the smaller group named below.

## Find a bridged tool

In `opencode` mode the session's opening note names every bridged tool it has; call one by its exact name. The names are `mcp_opencode_host.<tool>` for OpenCode's `read`, `write`, `edit`, `patch`, `glob`, `grep`, `shell`, `webfetch`, `websearch`, `todowrite`, `question`, `skill`, `subagent` and `execute` — and `mcp_opencode_host.list` on a host that offers a tool by that name, which OpenCode 2.5.1 does not. As many as the request carried, and no more. A tool that is absent is absent for this session, so read the note rather than assume.

In `vibe` mode bridged tools load on demand. When `mcp_opencode_host.subagent` is not in your tool list, look the name up with `search_tool_functions` itself — never inside `run_typescript`, whose `tools.*` holds different functions. One `details` call loads several schemas:

- `search_tool_functions({ mode: "best_match", query: "subagent" })` lists candidates.
- `search_tool_functions({ mode: "details", functions: ["mcp_opencode_host.subagent", "mcp_opencode_host.execute"] })` loads both.

Which tools are bridged follows the request. The plugin passes through what OpenCode offers — in `vibe` mode minus the tools Vibe already has — and the `hostTools` option can narrow the set further. Other `mcp_opencode_host.*` tools can appear from the user's own OpenCode MCP servers and plugins; read each one's own description for its input.

## Which tool to reach for

| Task | Use this | Not this |
| --- | --- | --- |
| Track the plan | `mcp_opencode_host.todowrite`, if present | Vibe's `todo`, which the user never sees |
| Ask the user a question | `mcp_opencode_host.question`, if present | Vibe's `ask_user_question` |
| Load a skill | `mcp_opencode_host.skill`, if present | Vibe's `skill`, which reads Vibe's folders rather than the user's OpenCode skills |
| Delegate work | `mcp_opencode_host.subagent` | Vibe's `agents.spawn`, which the user never sees |
| Run JavaScript over the tool catalog | `mcp_opencode_host.execute`, if present | — |
| Read, write, edit, grep, glob a project (plus `list` on a host that offers it) | `mcp_opencode_host.read`/`.write`/`.edit`/`.grep`/`.glob`/`.list` in `opencode` mode | Vibe's `read_file`, `write_file`, `edit`, `grep`, which are denied there |
| Run a command | `mcp_opencode_host.shell` in `opencode` mode | Vibe's `bash` or `process.start`, which are denied there |
| Collect a delegated child's result | nothing: end your turn | Vibe's `wait`, `task`, or polling |

`mcp_opencode_host.execute` runs JavaScript against the host's CodeMode catalog. A call is `await tools.<namespace>.<tool>({ ... })` in the `code` field.

In `vibe` mode Vibe's own `agents.spawn` stays the cheap choice for a short helper on your own model that the user does not need to watch; it does not exist in `opencode` mode, where `subagent` is the only way to delegate.

## Long commands and background work

Never sleep and never poll for background work.

In `opencode` mode a command goes through `mcp_opencode_host.shell` with no deadline of its own: OpenCode runs it in the foreground under its own timeout and returns its output when it finishes. A command that outlasts that timeout is moved to the background: OpenCode answers with a shell ID at once, and delivers its `<background-result kind="shell" ...>` as a new message after the command ends. There is nothing to wait for, so finish your remaining steps and end your turn.

## Delegating with `subagent`

- `agent`: a subagent, never a primary agent. OpenCode's built-ins are `general` for multi-step work and `explore` for read-only codebase search; a setup can remove them and add its own. A primary agent fails with `Agent <name> cannot run as a subagent`, and an unknown name with `Unknown agent: <name>`.
- `model`: `provider/model`, or `provider/model#variant` to pin a variant, as in `vibe-agent/zai-glm-5-3-flash#high`. A model the user names goes in exactly as written, and the call goes out at once. Leave `model` out when the user names none, so the child runs on the agent's own model.
- `description`: 3-5 words, shown to the user.
- `prompt`: the whole task. The child starts with fresh context, so restate every file, constraint and expected result.
- `sessionID`: pass the id an earlier call returned to send that child a follow-up.

Only a refusal earns a lookup: a call fails with `Model "<provider>/<id>" is not available.` and starts nothing. Then run this inside `execute` (`mcp_opencode_host.execute` in `opencode` mode):

```js
const r = await tools.opencode.models({ provider: "vibe-agent", query: "flash" })
return r
```

It returns each match's provider, id, name and variants.

The child runs in the background. The call returns a `sessionID` at once, and the result arrives as a `<background-result kind="subagent">` message after your turn ends, then again after each later round. Finish work that does not overlap, or say what you launched and end your turn.

One complete call:

```js
{ agent: "general", description: "audit the parser", model: "vibe-agent/zai-glm-5-3-flash#high", prompt: "Read src/parse.ts and list every place a parse error is swallowed. Report file:line and the fix for each, and change no files." }
```

## When you are the child

A Vibe session that is itself a subagent gets the same bridge, so this map applies unchanged. Whether it can delegate further depends on the agent it runs as and that agent's permissions. When `mcp_opencode_host.subagent` is not in your tool list and a search does not find it, do the work yourself.
