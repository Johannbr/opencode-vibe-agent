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
import { conversation, harness, userPrompt, type Harness } from "./lib/harness.ts"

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
 * A session seeded with `SYSTEM` whose second turn measures Vibe's context, then empties the
 * gauge the way a compaction does. `compactedFirst` runs the plugin's own `/compact` before
 * that turn, so the turn that restores the block compacts once more while it runs.
 */
async function measured(compactedFirst = false): Promise<Harness> {
  const h = harness({
    turns: [
      [{ text: "a" }],
      [
        { usage: { used: 1200, promptTokens: 100, completionTokens: 10 } },
        { usage: { used: 0, promptTokens: 200, completionTokens: 20 } },
        { text: "b" },
      ],
      [{ text: "c" }],
      [{ text: "d" }],
    ],
    compact: { summary: "Vibe remembered one." },
  })
  await h.drive({ prompt: request(SYSTEM, "one") })
  if (compactedFirst) await compacted(h, "one")
  await h.drive({ prompt: request(SYSTEM, "one", "two") })
  return h
}

/** The two requests after it: the one owed the block, and the one that is not. */
async function following(h: Harness): Promise<void> {
  await h.drive({ prompt: request(SYSTEM, "one", "two", "three") })
  await h.drive({ prompt: request(SYSTEM, "one", "two", "three", "four") })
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
    // `skill` tool of its own (ARCHITECTURE §4.6).
    expect(sent.startsWith(REOPENED)).toBe(true)
    expect(sent).toContain("Load every listed skill with `mcp_opencode_host.skill`.")
    expect(sent).toContain("Use the mcp_opencode_host.skill tool to load a skill")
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
    await h.drive({ prompt: request(SYSTEM, "one") })
    await h.drive({ prompt: request(changed, "one", "two") })
    await h.drive({ prompt: request(changed, "one", "two", "three") })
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
    // Still one Vibe session: a compaction is not a lineage boundary.
    expect(h.entries("recv").filter((entry) => entry.method === "session/new")).toHaveLength(1)
    await h.dispose()
  })

  test("a context gauge that empties after a measurement re-sends the block", async () => {
    const h = await measured()
    await following(h)
    const sent = h.prompts()
    // Vibe forwards no compaction event; the emptied gauge is the only notice (§3.3).
    expect(sent[2]!.startsWith(REOPENED)).toBe(true)
    expect(sent[3]).toBe("<user>\nfour\n</user>")
    expect(h.events.filter((entry) => entry.event === "system.resent")).toMatchObject([
      { data: { reason: "compacted", replaces: true } },
    ])
    await h.dispose()
  })

  test("a fresh Vibe session's zero is not a compaction", async () => {
    const h = harness({
      turns: [
        [{ text: "a" }],
        [{ usage: { used: 1200, promptTokens: 100, completionTokens: 10 } }, { text: "b" }],
        [{ text: "c" }],
        [{ text: "d" }],
      ],
    })
    await h.drive({ prompt: request(SYSTEM, "one") })
    await h.drive({ prompt: request(SYSTEM, "one", "two") })
    // An edited first message is a new lineage: the fresh Vibe session has measured no call,
    // so its `session/new` reports `used: 0`, which is not the compaction that reading means.
    await h.drive({ prompt: request(SYSTEM, "uno", "three") })
    expect(h.entries("recv").filter((entry) => entry.method === "session/new")).toHaveLength(2)
    expect(h.events.some((entry) => entry.event === "compaction.usage-reset")).toBe(false)
    expect(h.events.some((entry) => entry.event === "system.resent")).toBe(false)
    // The seed carried the block, so the turn after it carries none.
    await h.drive({ prompt: request(SYSTEM, "uno", "three", "four") })
    expect(h.prompts().at(-1)).toBe("<user>\nfour\n</user>")
    await h.dispose()
  })

  test("a compaction during the turn that sent the block still owes the next prompt", async () => {
    const h = await measured(true)
    await following(h)
    const sent = h.prompts()
    expect(sent[2]!.startsWith(REOPENED)).toBe(true)
    expect(sent[3]!.startsWith(REOPENED)).toBe(true)
    expect(sent[4]).toBe("<user>\nfour\n</user>")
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
