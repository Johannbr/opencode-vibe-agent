// The `<opencode-system>` block beyond a Vibe session's first prompt (ARCHITECTURE §3.2,
// §3.3): OpenCode applies the agent role and instructions on every request, so a session
// whose system content changed receives the new block and is told it replaces the earlier
// one, and a session Vibe compacted receives the block once more. Neither a change nor a
// compaction restarts the session, and a turn that changes nothing carries no block at all.

import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { LanguageModelV3Prompt } from "@ai-sdk/provider"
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

  test("changed system content is sent again and says it replaces the earlier one", async () => {
    const h = scripted()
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
    expect(h.events.filter((entry) => entry.event === "system.resent")).toMatchObject([
      { data: { reason: "changed", replaces: true } },
    ])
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
