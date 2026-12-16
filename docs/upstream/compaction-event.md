# Notify the client when Vibe compacts a session

## Problem

A client that runs Vibe as its model loop has no system-append call, so the instructions OpenCode applies on every
request travel in the user turn, inside an `<opencode-system>` block. A compaction may drop the block — the latest
copy, re-sent in a later user turn, is not the first message Vibe kept — so the client may have to send it again, and
nothing promises it when. What crosses ACP today is a checkpoint projected as a tool call, and a context gauge that
falls, which the client reads as the evidence of one.

## Observed — vibe-acp 3.2.3

A successful compaction resets the AppServer's reading with `context_reading(0)`
(`app_server/_session_api_session.py:826-830`; the predicate is `_compaction_resets`, same file, 932-948).
`_advance_stats` (`app_server/_unified_harness_backend_adapter.py:29164-29181`) holds the last reading when a snapshot
measured no call, and `acp/agent.py:2332-2345` sends `usage_update` with `used=stats.context_tokens`. The gauge goes out
when a `StatsUpdated` event arrives (`acp/agent.py:1085-1086`), so it describes the snapshot it was taken from.

The compaction itself is projected as `PublicCheckpointEntry(kind="compaction", message="Compacting context")`
(`app_server/_projector.py:469-495`), which `acp/session_updates.py:813-849` turns into a `tool_call` and a
`tool_call_update` carrying `_meta.checkpoint_kind: "compaction"`. That pair is a checkpoint row with `kind: "think"`,
no `_meta.tool_name`, and no compaction id beyond `toolCallId`; per mistralai/mistral-vibe#1890 it arrives once
summarization has started. `replay_session_updates` replays it on `session/load` as the same `tool_call`
(`acp/session_updates.py:128-158`).

The ACP schema carries a compaction variant that the agent never sends. `acp/schema.py` — generated for
`agent_client_protocol` 1.0.0, schema-v1.23.0 — defines `CompactionUpdate` at 4346-4387 (`compactionId`, a `status` of
`in_progress`/`completed`/`failed`/`cancelled`, an optional `summary`, an optional `error`), puts
`SessionUpdateCompactionUpdate` in the `SessionNotification.update` union at 5593-5595 behind
`ClientSessionCapabilities.compaction` (`acp/schema.py:4412-4419`). Nothing in `vibe/acp/` constructs either variant;
`initialize` advertises the agent's session capabilities without a compaction member (`acp/agent.py:768-780`); and the
client's capability is never read.

Live, the host `/compact` path was exercised and Vibe kept the first message in the compacted history. A mid-turn
automatic compaction was not observed live; the two signals above are all a client has for one.

## Requested change

Guarantee the compaction checkpoint: the `tool_call_update` carrying `_meta.checkpoint_kind: "compaction"` and
`status: "completed"` reaches the client before its next prompt, and `session/load` replays it as a `tool_call` under
the same `_meta` (`acp/session_updates.py:128-158`). The pair already crosses ACP; what is missing is the guarantee and
the deadline. A client that reads it knows the context it held is gone, and the checkpoint row it renders is one it can
suppress by the same `_meta`.

The alternative is the typed variant the schema already declares. `SessionUpdateCompactionUpdate`
(`acp/schema.py:4913-4916`) is `CompactionUpdate` with `sessionUpdate: "compaction_update"`; emit it with
`status: "completed"` when a compaction completes, and replay it on `session/load`:

```json
{"sessionUpdate": "compaction_update", "compactionId": "…", "status": "completed", "_meta": {"trigger": "automatic"}}
```

It is gated on `ClientSessionCapabilities.compaction` (`acp/schema.py:4412-4419`), which the schema marks **UNSTABLE**
and "not part of the spec yet"; a client that does not advertise the capability sees today's updates and nothing more.
The fact is all a client needs: the `summary` may stay optional and absent. `trigger` is not in `CompactionUpdate`
today; a member there, or a key in `_meta`, separates an automatic compaction from a user-issued `/compact`.

## Why the context gauge is not enough

`usage_update.used` is a measurement of one model call, and zero is not unique to a compaction:

- `session/new` and `session/load` both send a `usage_update` for a session that has measured no call, and
  `context_tokens` starts at 0 (`app_server/models.py:525`). There, zero means nothing has been measured yet.
- An unmeasured snapshot holds the last reading rather than zeroing it (`_advance_stats`, above), so the reset is
  visible only in a snapshot taken between the compaction and the next model call.
- A mid-turn compaction can be followed by that call's own measurement before any snapshot carries the zero:
  `_advance_stats` reads `current.session.context_usage`, which the next call has already replaced. The zero does not
  reach the client, and the client keeps a block the compaction removed — the session then runs without the
  instructions the block carried.
- The checkpoint pair is a trace, but not a contract: a client must recognise it by `_meta`, and nothing promises it
  before the next prompt.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1703 — client-provided session system instructions in append mode;
  the missing append call the `<opencode-system>` block substitutes for.
- https://github.com/mistralai/mistral-vibe/issues/1890 — let ACP clients turn off automatic compaction; notes that the
  checkpoint `tool_call` arrives after summarization has started.
