# Keep the compaction checkpoint a stable ACP contract

## Problem

A client that runs Vibe as its model loop has no system-append call, so the instructions OpenCode applies on every
request travel in the user turn, inside an `<opencode-system>` block, and a compaction may drop that block. The client
sends it again after Vibe compacts, and the only thing it can read is a checkpoint Vibe projects as a tool call. That
projection is declared temporary in the source: `CompactStartEvent` and `CompactEndEvent` both carry "WORKAROUND: Using
tool_call to communicate compact events to the client. This should be revisited when the ACP protocol defines how
compact events should be represented." (`core/types.py:483-503`). ACP documents none of it, so a client that reads it
depends on a private shape one release may change without saying so.

ACP does declare a typed compaction update, `CompactionUpdate` (`acp/schema.py:4346-4379`, validators at 4381-4389)
sent as `SessionUpdateCompactionUpdate` (`acp/schema.py:4913-4916`), and this agent never emits it: nothing in `acp/`
constructs either variant. The field that gates it, `ClientSessionCapabilities.compaction`
(`acp/schema.py:4412-4421`), is marked **UNSTABLE**, "not part of the spec yet", and the agent never reads it.

## Observed — vibe-acp 3.2.3

The compaction is `PublicCheckpointEntry(kind="compaction", message="Compacting context")`, projected at
`app_server/_projector.py:468-515`, and `acp/session_updates.py:813-849` sends it as two updates:

- a `tool_call` with `status: "in_progress"`, title `Compacting context`, `rawInput`
  `{currentContextTokens, threshold}`;
- a `tool_call_update` with `status: "completed"`, title `Context compacted`, `rawOutput`
  `{summaryLength, oldSessionId, newSessionId}`.

Both carry `_meta.checkpoint_kind: "compaction"`, `kind: "think"` and no `_meta.tool_name`; one `toolCallId` correlates
them and nothing else does. Success is Vibe's own predicate, `_compaction_resets`
(`app_server/_session_api_session.py:932-946`): `outcome` absent or `"compacted"`, and `error` null. `"failed"`,
`"cancelled"` and a non-null `error` describe a compaction that left the context as it was.

`session/load` replays the entry as one `tool_call`, not a pair: the entry's end status (`completed` here), every
detail in `rawInput`, no `rawOutput` (`acp/session_updates.py:141-154`). A client should treat that as terminal — the
same entry, already finished, with no `tool_call_update` to follow.

## Requested change

Document this pair as a stable ACP contract and keep it across releases: the same `_meta.checkpoint_kind`, the same
`kind: "think"`, one `toolCallId`, the fields above, and delivery before the client's next prompt. Keep the replay
shape too, or provide an equivalent terminal form: one `tool_call` at the entry's end status, details in `rawInput`.
Emit the pair whatever the client advertises — the typed update's gate decides nothing today, so a client that cannot
advertise it must keep receiving the pair, and a `compaction_update` sent to one that does should be sent alongside, not
instead.

## Why it matters

Instructions that travel in the user turn have to be re-sent after a compaction, and this checkpoint is the only signal
that arrives when Vibe compacts inside a prompt. A compaction the client asks for is visible in its own request; an
automatic one is not. A documented contract is what makes that re-send safe to build on.

## Related

- https://github.com/mistralai/mistral-vibe/issues/1703 — client-provided session system instructions in append mode;
  the missing append call the `<opencode-system>` block substitutes for.
- https://github.com/mistralai/mistral-vibe/issues/1890 — notes that the checkpoint `tool_call` arrives once
  summarization has started.
