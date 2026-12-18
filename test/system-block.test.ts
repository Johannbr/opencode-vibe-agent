// The `<opencode-system>` block beyond a Vibe session's first prompt (ARCHITECTURE §3.2,
// §3.3): OpenCode applies the agent role and instructions on every request, so a session
// whose system content changed receives the new block and is told it replaces the earlier
// one, and a session Vibe compacted receives the block once more. Neither a change nor a
// compaction restarts the session, and a turn that changes nothing carries no block at all.

import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { LanguageModelV3FunctionTool, LanguageModelV3Prompt } from "@ai-sdk/provider"
import { STORAGE_SESSION } from "../src/config.ts"
import { SYSTEM_REPLACES } from "../src/model/prompt.ts"
import { compactionAnswer } from "../src/plugin.ts"
import { conversation, harness, toolCalls, toolResults, userPrompt, type Harness } from "./lib/harness.ts"

const SYSTEM = "You are OpenCode."

/** The block a re-sent system message opens with, after the tag. */
const REOPENED = `<opencode-system>\n${SYSTEM_REPLACES}\n`

/** A request as OpenCode sends it: the system content, then the visible conversation. */
function request(system: string, ...texts: string[]): LanguageModelV3Prompt {
  return [{ role: "system", content: system }, ...conversation(...texts)]
}

/** A request carrying two system messages, as a host with two instruction layers sends one. */
function layered(first: string, second: string, ...texts: string[]): LanguageModelV3Prompt {
  return [
    { role: "system", content: first },
    { role: "system", content: second },
    ...conversation(...texts),
  ]
}

/** Drives turns `from`..`count` of one session, each adding one user message, under `system`. */
async function driveTurns(h: Harness, count: number, system = SYSTEM, from = 1): Promise<void> {
  const texts = ["one", "two", "three", "four"]
  for (let turn = from; turn <= count; turn += 1) {
    await h.drive({ prompt: request(system, ...texts.slice(0, turn)) })
  }
}

/** Nothing compacted, so turn three carried the message alone and no note was written. */
function expectNoResend(h: Harness): void {
  expect(h.prompts()[2]).toBe("<user>\nthree\n</user>")
  expect(h.events.some((entry) => entry.event === "system.resent")).toBe(false)
}

/** What each `system.resent` note said, in order: the reason and whether a block was replaced. */
function resent(h: Harness): unknown[] {
  return h.events
    .filter((entry) => entry.event === "system.resent")
    .map((entry) => ({ reason: entry.data?.reason, replaces: entry.data?.replaces }))
}

/** One host tool, as `options.tools` carries it: only the name reaches the note. */
function tool(name: string): LanguageModelV3FunctionTool {
  return { type: "function", name, description: `${name} tool`, inputSchema: { type: "object", properties: {} } }
}

/** The row this plugin wrote for the session, as a case reads it back. */
function stored(h: Harness): { readonly seen?: { readonly count?: number } } | undefined {
  // SAFETY: the row is this plugin's own, written through the same storage the harness holds.
  return h.storage.values.get(STORAGE_SESSION + "session-1") as
    | { readonly seen?: { readonly count?: number } }
    | undefined
}

/**
 * Runs the plugin's compaction hook on the messages OpenCode summarized, as the host does
 * before it stores a summary: Vibe's `/compact` is sent and its summary captured.
 */
async function compacted(h: Harness, ...texts: string[]): Promise<void> {
  const messages = texts.map((text) => ({ role: "user" as const, content: [{ type: "text" as const, text }] }))
  await Effect.runPromise(compactionAnswer(h.sessions)({ sessionID: "session-1", messages }))
}

/** Four scripted turns and a `/compact` summary, for the cases that compact. */
function scripted(): Harness {
  return harness({
    turns: [[{ text: "a" }], [{ text: "b" }], [{ text: "c" }], [{ text: "d" }]],
    compact: { summary: "Vibe remembered one." },
  })
}

/**
 * A session seeded with `SYSTEM` whose second turn carries Vibe's automatic compaction
 * checkpoint: the start while the summary runs, then the terminal update this case names. No
 * terminal update leaves a checkpoint that only started.
 */
function checkpointed(
  terminal?: { readonly status?: string; readonly carrier?: "tool_call" | "tool_call_update"; readonly rawOutput?: unknown },
  options: Parameters<typeof harness>[1] = {},
): Harness {
  return harness(
    {
      turns: [
        [{ text: "a" }],
        [
          { checkpoint: { id: "cp-1" } },
          ...(terminal === undefined ? [] : [{ checkpoint: { id: "cp-1", ...terminal } }]),
          { text: "b" },
        ],
        [{ text: "c" }],
        [{ text: "d" }],
      ],
    },
    options,
  )
}

describe("the system block after a session's first prompt", () => {
  test("the first prompt carries it, without claiming to replace anything", async () => {
    const h = scripted()
    await h.drive({ prompt: request(SYSTEM, "one") })
    const sent = h.prompts()[0]!
    expect(sent.startsWith("<opencode-transcript>\n<opencode-system>\n")).toBe(true)
    expect(sent).toContain(SYSTEM)
    expect(sent).not.toContain(SYSTEM_REPLACES)
    await h.dispose()
  })

  test("the same system content on the next turn carries no block", async () => {
    const h = scripted()
    await h.drive({ prompt: request(SYSTEM, "one") })
    await h.drive({ prompt: request(SYSTEM, "one", "two") })
    const sent = h.prompts()
    expect(sent[0]).toContain(SYSTEM)
    // Vibe already holds the block, so the second prompt is the message alone.
    expect(sent[1]).toBe("<user>\ntwo\n</user>")
    expect(h.events.some((entry) => entry.event === "system.resent")).toBe(false)
    await h.dispose()
  })

  test.each(["vibe", "opencode"] as const)(
    "changed system content is sent again in %s mode and says it replaces the earlier one",
    async (mode) => {
      const h = harness(
        { turns: [[{ text: "a" }], [{ text: "b" }]] },
        mode === "vibe" ? {} : { hostTools: [], toolMode: mode },
      )
      await h.ready()
      await h.drive({ prompt: request(SYSTEM, "one") })
      await h.drive({ prompt: request("You are the research subagent.", "one", "two") })
      const sent = h.prompts()[1]!
      expect(sent.startsWith(REOPENED)).toBe(true)
      expect(sent).toContain("You are the research subagent.")
      expect(sent).not.toContain(SYSTEM)
      expect(sent.endsWith("<user>\ntwo\n</user>")).toBe(true)
      // The block changed, not the history: the same child, the same Vibe session, and the
      // delivered lineage still counts both messages.
      expect(h.entries("start")).toHaveLength(1)
      expect(stored(h)?.seen?.count).toBe(2)
      // A change is the reason, and the session did receive the block it replaces.
      expect(resent(h)).toEqual([{ reason: "changed", replaces: true }])
      await h.dispose()
    },
  )

  test("a refused turn does not consume the block, so the retry still carries it", async () => {
    const h = harness({
      // -32602 is JSON-RPC rejecting the request itself: nothing ran, nothing was read.
      turns: [[{ text: "a" }], [{ failPrompt: "the turn was refused", failCode: -32602 }], [{ text: "b" }]],
      silent: true,
    })
    await h.drive({ prompt: request(SYSTEM, "one") })
    const changed = "You are the research subagent."
    const refused = await h.settle({ prompt: request(changed, "one", "two") })
    expect(String(refused.error)).toContain("the turn was refused")
    // A turn Vibe refused sent nothing, so it has nothing to report either.
    expect(resent(h)).toEqual([])

    // The session never received the new block, so the retry announces it again.
    await h.drive({ prompt: request(changed, "one", "two") })
    expect(h.prompts().at(-1)!.startsWith(REOPENED)).toBe(true)
    expect(resent(h)).toEqual([{ reason: "changed", replaces: true }])
    await h.dispose()
  })

  test("a reseed records the block, so the turn after it carries none", async () => {
    const h = scripted()
    await h.drive({ prompt: request(SYSTEM, "one") })
    // An edited first message is a new lineage: its seed carries the block again.
    await h.drive({ prompt: request(SYSTEM, "uno", "two") })
    expect(h.prompts()[1]!.startsWith("<opencode-transcript>\n<opencode-system>\n")).toBe(true)
    await h.drive({ prompt: request(SYSTEM, "uno", "two", "three") })
    expect(h.prompts()[2]).toBe("<user>\nthree\n</user>")
    await h.dispose()
  })

  test("two system messages arrive in one announced block", async () => {
    const h = scripted()
    await h.drive({ prompt: layered(SYSTEM, "Second layer: write tests.", "one") })
    await h.drive({ prompt: layered(SYSTEM, "Second layer: run the tests.", "one", "two") })
    const sent = h.prompts()[1]!
    // One wrapper, so one sentence announces what replaced the earlier block.
    expect(sent.split("<opencode-system>")).toHaveLength(2)
    expect(sent.split("</opencode-system>")).toHaveLength(2)
    expect(sent.split(SYSTEM_REPLACES)).toHaveLength(2)
    expect(sent).toContain("Second layer: run the tests.")
    expect(sent).not.toContain("write tests")
    await h.dispose()
  })

  test("a re-sent block points the skill catalogue at the bridged loader too", async () => {
    const h = harness({ turns: [[{ text: "a" }], [{ text: "b" }]] }, { hostTools: [], toolMode: "opencode" })
    await h.ready()
    const catalogue = [
      "Use the skill tool to load a skill when a task matches its description.",
      "<available_skills>",
      "  <skill>",
      "    <id>vibe-agent-host-tools</id>",
      "  </skill>",
      "</available_skills>",
    ].join("\n")
    await h.drive({ prompt: request(catalogue, "one"), tools: [tool("skill")] })
    await h.drive({ prompt: request(`${catalogue}\nMore rules.`, "one", "two"), tools: [tool("skill")] })
    const sent = h.prompts()[1]!
    // The re-send carries the same rewritten catalogue the seed carries: the child has no
    // `skill` tool of its own (ARCHITECTURE §4.6), and a bridged one is reached from a
    // `run_typescript` program rather than by a top-level call.
    expect(sent.startsWith(REOPENED)).toBe(true)
    expect(sent).toContain("Load a listed skill by awaiting `tools.mcp_opencode_host.skill({ id: '<skill id>' })` in `run_typescript`.")
    expect(sent).toContain("Use the `tools.mcp_opencode_host.skill({ id })` call to load a skill")
    expect(sent).not.toContain("Use the skill tool")
    await h.dispose()
  })

  test("a reordered tool list is not a change", async () => {
    const h = harness({ turns: [[{ text: "a" }], [{ text: "b" }]] }, { hostTools: [], toolMode: "opencode" })
    await h.ready()
    await h.drive({ prompt: request(SYSTEM, "one"), tools: [tool("read"), tool("shell")] })
    await h.drive({ prompt: request(SYSTEM, "one", "two"), tools: [tool("shell"), tool("read")] })
    // The note names the same set, so the block it belongs to did not change.
    expect(h.prompts()[1]).toBe("<user>\ntwo\n</user>")
    await h.dispose()
  })

  test("a changed block is not sent a third time when nothing changed after it", async () => {
    const h = scripted()
    const changed = "You are the research subagent."
    await driveTurns(h, 1)
    await driveTurns(h, 3, changed, 2)
    const sent = h.prompts()
    expect(sent[1]!.startsWith(REOPENED)).toBe(true)
    expect(sent[2]).toBe("<user>\nthree\n</user>")
    await h.dispose()
  })
})

describe("the system block after a Vibe compaction", () => {
  test("the next prompt carries it once, and the one after does not", async () => {
    const h = scripted()
    await h.drive({ prompt: request(SYSTEM, "one") })
    await h.drive({ prompt: request(SYSTEM, "one", "two") })
    await compacted(h, "one", "two")
    await h.drive({ prompt: request(SYSTEM, "one", "two", "three") })
    await h.drive({ prompt: request(SYSTEM, "one", "two", "three", "four") })
    const sent = h.prompts()
    expect(sent.filter((prompt) => prompt === "/compact")).toHaveLength(1)
    // The compaction may have dropped the block, so the very next prompt restores it.
    const after = sent[3]!
    expect(after.startsWith(REOPENED)).toBe(true)
    expect(after).toContain(SYSTEM)
    expect(after.endsWith("<user>\nthree\n</user>")).toBe(true)
    expect(sent[4]).toBe("<user>\nfour\n</user>")
    // Exactly one: the hook's `/compact` counted once, and the turn that carried the block
    // after it did not count again.
    expect(h.events.filter((entry) => entry.event === "system.resent")).toMatchObject([
      { data: { reason: "compacted", replaces: true } },
    ])
    // Still one Vibe session: a compaction is not a lineage boundary.
    expect(h.entries("recv").filter((entry) => entry.method === "session/new")).toHaveLength(1)
    await h.dispose()
  })

  test.each(["vibe", "opencode"] as const)(
    "a successful compaction checkpoint re-sends the block once in %s mode, and is no part",
    async (mode) => {
      const h = checkpointed(
        {
          status: "completed",
          rawOutput: { summaryLength: 40, oldSessionId: "vibe-1", newSessionId: "vibe-2" },
        },
        mode === "vibe" ? {} : { hostTools: [], toolMode: mode },
      )
      await h.ready()
      await driveTurns(h, 1)
      const parts = await h.drive({ prompt: request(SYSTEM, "one", "two") })
      // A wire-shape guard, not this branch's proof: `track` would drop the checkpoint anyway,
      // because it carries no `_meta.tool_name`. The re-send asserted below is what proves the
      // branch ran.
      expect(toolCalls(parts)).toEqual([])
      expect(toolResults(parts)).toEqual([])
      await driveTurns(h, 4, SYSTEM, 3)
      const sent = h.prompts()
      expect(sent[2]!.startsWith(REOPENED)).toBe(true)
      expect(sent[2]).toContain(SYSTEM)
      expect(sent[2]!.endsWith("<user>\nthree\n</user>")).toBe(true)
      expect(sent[3]).toBe("<user>\nfour\n</user>")
      // Once: the completion is the count, and the start beside it is not a second one.
      expect(h.events.filter((entry) => entry.event === "system.resent")).toMatchObject([
        { data: { reason: "compacted", replaces: true } },
      ])
      await h.dispose()
    },
  )

  test.each([
    ["a checkpoint that only started", undefined],
    [
      "a completion that failed",
      { status: "completed", rawOutput: { outcome: "failed", error: { code: "compaction_failed" } } },
    ],
    ["a completion that was cancelled", { status: "completed", rawOutput: { outcome: "cancelled" } }],
    [
      "a completion carrying an error",
      { status: "completed", rawOutput: { summaryLength: 0, error: { code: "compaction_failed" } } },
    ],
  ] as const)("%s re-sends nothing", async (_label, terminal) => {
    const h = checkpointed(terminal)
    await driveTurns(h, 3)
    // Nothing emptied the context, so the block the seed carried is still the one Vibe holds.
    expectNoResend(h)
    await h.dispose()
  })

  test("a completion delivered twice counts once", async () => {
    const delivered = [
      { checkpoint: { id: "cp-1" } },
      { checkpoint: { id: "cp-1", status: "completed", rawOutput: { summaryLength: 40 } } },
    ]
    const h = harness({
      turns: [[{ text: "a" }], [...delivered, { text: "b" }], [...delivered, { text: "c" }], [{ text: "d" }]],
    })
    await driveTurns(h, 4)
    const sent = h.prompts()
    // One checkpoint, one restored block: the same completion arriving a second time is not a
    // second compaction (§3.3).
    expect(sent[2]!.startsWith(REOPENED)).toBe(true)
    expect(sent[3]).toBe("<user>\nfour\n</user>")
    expect(h.events.filter((entry) => entry.event === "system.resent")).toHaveLength(1)
    await h.dispose()
  })

  test("a completed checkpoint in the replay shape does not count", async () => {
    const h = checkpointed({
      status: "completed",
      carrier: "tool_call",
      rawOutput: { summaryLength: 40, oldSessionId: "vibe-1", newSessionId: "vibe-2" },
    })
    await driveTurns(h, 3)
    // This models the shape a `session/load` replay carries rather than performing a load: one
    // `tool_call` with the row's end status and its details in `rawInput`
    // (`vibe/acp/session_updates.py:142-158`), never a completion update. Only a completion
    // counts, so nothing here owes a re-send.
    expectNoResend(h)
    await h.dispose()
  })

  test("a compaction during the turn that sent the block still owes the next prompt", async () => {
    const h = harness({
      turns: [
        [{ text: "a" }],
        [
          { checkpoint: { id: "cp-1" } },
          {
            checkpoint: {
              id: "cp-1",
              status: "completed",
              rawOutput: { outcome: "compacted", summaryLength: 12 },
            },
          },
          { text: "b" },
        ],
        [{ text: "c" }],
        [{ text: "d" }],
      ],
    })
    const changed = "You are the research subagent."
    await driveTurns(h, 1)
    // The block changed on this turn, so this turn sends it — and the compaction that may drop
    // it runs while this same turn is live, after the block was written into the prompt.
    await driveTurns(h, 4, changed, 2)
    const sent = h.prompts()
    expect(sent[1]!.startsWith(REOPENED)).toBe(true)
    expect(sent[2]!.startsWith(REOPENED)).toBe(true)
    expect(sent[3]).toBe("<user>\nfour\n</user>")
    await h.dispose()
  })

  test("a command prompt stays the command alone, and the block follows on the next one", async () => {
    const h = scripted()
    await h.drive({ prompt: request(SYSTEM, "one") })
    await compacted(h, "one")
    await h.drive({ prompt: request(SYSTEM, "one", "/usage") })
    await h.drive({ prompt: request(SYSTEM, "one", "/usage", "two") })
    const sent = h.prompts()
    // Vibe runs a command only when the prompt opens with it (§3.2).
    expect(sent.at(-2)).toBe("/usage")
    expect(sent.at(-1)!.startsWith(REOPENED)).toBe(true)
    await h.dispose()
  })
})

test("a first prompt with no system message still carries none", async () => {
  const h = scripted()
  await h.drive({ prompt: userPrompt("one") })
  await h.drive({ prompt: conversation("one", "two") })
  expect(h.prompts()[1]).toBe("<user>\ntwo\n</user>")
  await h.dispose()
})
