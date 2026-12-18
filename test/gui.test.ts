// The desktop app's entrypoint (ARCHITECTURE §3.10, §3.11).
//
// The entry is a Psychoscript plugin folder: `plugin.toml` names `init.js` as the window half,
// and the host evaluates that file once per window with `@opencode/plugin` in scope. So the only
// honest test is the host's own: read the file, evaluate it the way the host does, and drive the
// setup it defines with a fake window. What is asserted is what the window was asked to show,
// argument for argument, because a toast whose description is `undefined` is a bug the host would
// display as an empty rectangle rather than as a failure.

import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { PLUGIN_ID } from "../src/config.ts"
import { NOTICE_EVENT_TYPE } from "../src/notices.ts"
import type { Notice } from "../src/notices.ts"

const DIRECTORY = new URL("../src/gui-experimental/", import.meta.url)
const SOURCE = readFileSync(new URL("init.js", DIRECTORY), "utf8")
const MANIFEST = readFileSync(new URL("plugin.toml", DIRECTORY), "utf8")

/** One tick of the host's own loop: what a `pending` promise that already resolved needs. */
function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** One notice as the server raises it, with only what a case cares about spelled out. */
function notice(overrides: Partial<Notice> = {}): Notice {
  return {
    id: "error-1",
    level: "error",
    title: "Vibe Agent",
    message: "runtime.placeholder no runtime was found",
    at: 1,
    ...overrides,
  }
}

/** The toast an error notice earns, for the cases whose subject is not the toast's shape. */
function errorToast(message: string): ToastAsk {
  return { title: "Vibe Agent", description: message, variant: "error", duration: 20 }
}

/** The toast the window is asked to show (contract 1.21, `ToastSpec`). */
interface ToastAsk {
  readonly title: string
  readonly description?: string
  readonly variant?: string
  readonly duration?: number
}

/** The system notification it sends, which the host shows while the window is not in front. */
interface NotifyAsk {
  readonly id?: string
  readonly title: string
  readonly body?: string
  readonly variant?: string
}

/** What a case hands the bus: a notice, or a payload that is deliberately not one. */
type Payload = { readonly [K in keyof Notice]?: Notice[K] | string } | readonly Notice[] | undefined

/** What the server's event stream delivers: the event, with the notice as its payload. */
interface ServerEvent {
  readonly type: string
  readonly data: Payload
  readonly serverId: string
}

/** The arguments a signal fires with: a notice event's, or a change's, which are none. */
type SignalArgs = readonly [] | readonly [ServerEvent]

/** One connection to a signal, as the contract's `Connection`. */
interface Connection {
  readonly Connected: boolean
  Disconnect(): void
}

/** One event source, as the contract's `Signal`: the entry only ever connects to it. */
interface FakeSignal {
  Connect(callback: (...args: SignalArgs) => void): Connection
  /** Every handler connected to it, in order. */
  readonly handlers: ((...args: SignalArgs) => void)[]
  /** Fires every handler, as the host would. */
  fire(...args: SignalArgs): void
}

function signal(): FakeSignal {
  const handlers: ((...args: SignalArgs) => void)[] = []
  return {
    handlers,
    Connect(callback) {
      handlers.push(callback)
      return { Connected: true, Disconnect: () => handlers.splice(handlers.indexOf(callback), 1) }
    },
    fire(...args) {
      // A snapshot: a handler that disconnects while the host is firing must not skip another.
      for (const handler of handlers.slice()) handler(...args)
    },
  }
}

/** What one `pending` call answers: the contract's `ServerResponse`, narrowed to what is read. */
interface ServerAnswer {
  readonly ok: boolean
  readonly status: number
  readonly json?: { readonly notices?: readonly Notice[] }
}

/** What the window's `Server` service answered, per call, and what it was asked. */
interface FakeServer {
  /** Every `[rpcId, method]` this window asked for, in order. */
  readonly called: string[][]
  readonly OnEvent: (prefix: string) => FakeSignal
  /** The plugin's own rpc, answered the way the host answers it. */
  readonly RpcAsync: (rpcId: string, method: string) => Promise<ServerAnswer>
  /** The live event stream the window was handed, so a case can deliver a notice. */
  readonly events: FakeSignal
  /** The prefix it subscribed for, or `undefined` when it subscribed to nothing. */
  readonly prefix: string | undefined
}

/** The four host services the entry may touch, as a case hands them over. */
interface Services {
  readonly Toast: { Show(toast: ToastAsk): void }
  readonly Notifications: { Notify(ask: NotifyAsk): void }
  readonly Server: FakeServer
  readonly Servers: { Current(): string | null; Changed: FakeSignal }
}

/** What the entry's setup is handed: the plugin's identity and the services it asks for. */
interface GuiContext {
  readonly id: string
  readonly half: "window"
  readonly GetService: (name: keyof Services) => Services[keyof Services]
}

/** The module object the host evaluates: what the entry assigned to `module.exports`. */
interface EntryModule {
  exports: { setup?: (ctx: GuiContext) => void }
}

interface Rig {
  readonly toasts: ToastAsk[]
  readonly notifications: NotifyAsk[]
  readonly server: FakeServer
  /** The key changes, as switching a tab to another server does. */
  change(key: string | null): void
  /** The host disabling or reloading the plugin: the signal aborts before anything else runs. */
  abort(): void
  /** What the server's stream delivers. */
  deliver(data: Payload): void
  /** The plugin goes away: the signal's host stub leaves with it. */
  close(): void
}

/**
 * The entry as the host sees it: evaluated with `require` bound to the plugin API alone, then the
 * setup it defined handed a window. `pending` is what the case wants the server to answer, per
 * call, and the fake services are the four the entry may touch.
 */
function window(
  options: {
    pending?: (call: number) => Promise<ServerAnswer>
    serverKey?: string | null
  } = {},
): Rig {
  const toasts: ToastAsk[] = []
  const notifications: NotifyAsk[] = []
  const calls: string[][] = []
  const events = signal()
  const changed = signal()
  let prefix: string | undefined
  let answered = 0

  const server: FakeServer = {
    called: calls,
    events,
    get prefix() {
      return prefix
    },
    OnEvent(name) {
      prefix = name
      return events
    },
    // The contract's `ServerResponse`: what the plugin's own `pending` method answers, wrapped the
    // way the host wraps an HTTP answer.
    RpcAsync: (rpcId: string, method: string) => {
      calls.push([rpcId, method])
      answered += 1
      return options.pending?.(answered) ?? Promise.resolve({ ok: true, status: 200, json: { notices: [] }, text: "" })
    },
  }

  // The server this window works with: `null` is a window that has none, which is what the app
  // reports before it connects.
  let key: string | null = options.serverKey ?? "local"
  const services: Services = {
    Toast: {
      Show: (toast: ToastAsk) => {
        toasts.push(toast)
        return { Dismiss: () => {}, Update: () => {} }
      },
    },
    Notifications: {
      Notify: (ask: NotifyAsk) => {
        notifications.push(ask)
      },
    },
    Server: server,
    Servers: {
      Current: () => key,
      Changed: changed,
    },
  }

  const controller = new AbortController()
  // SAFETY: the host puts `task` on the half's global scope and a test process has none; the stub
  // is installed for this window's lifetime and put back by `close`.
  const globals = globalThis as { task?: { signal: AbortSignal } }
  const previous = globals.task
  globals.task = { signal: controller.signal }

  const module: EntryModule = { exports: {} }
  // The host's contract with a plugin module: `require` resolves the plugin API and nothing else,
  // so a module that reached for another dependency fails the case instead of resolving one.
  new Function("require", "module", "exports", SOURCE)(
    (id: string) => {
      if (id !== "@opencode/plugin") throw new Error(`the GUI entry required ${id}`)
      return {
        contract: "1.21",
        // The real library hands back an opaque half; the case needs the setup inside it.
        defineWindow: (setup: (ctx: GuiContext) => void) => ({ setup }),
        defineApp: (setup: (ctx: GuiContext) => void) => ({ setup }),
      }
    },
    module,
    module.exports,
  )

  const setup = module.exports.setup
  if (setup === undefined) throw new Error("the entry defined no window half")
  setup({ id: PLUGIN_ID, half: "window", GetService: (name) => services[name] })

  return {
    toasts,
    notifications,
    server,
    change(next) {
      key = next
      changed.fire()
    },
    abort() {
      controller.abort()
    },
    deliver(data) {
      events.fire({ type: NOTICE_EVENT_TYPE, data, serverId: key ?? "local" })
    },
    close() {
      globals.task = previous
    },
  }
}

describe("the GUI plugin's manifest", () => {
  test("it names the window half it ships, under the plugin's own id", () => {
    // The host reads `plugin.toml` and loads `entry` beside it: a manifest that names another
    // file is a window half that never runs, which the app reports nowhere.
    expect(MANIFEST).toMatch(new RegExp(`^id = "${PLUGIN_ID}"$`, "mu"))
    expect(MANIFEST).toMatch(/^entry = "init\.js"$/mu)
    expect(MANIFEST).toMatch(/^contract = "\d+\.\d+"$/mu)
    expect(existsSync(new URL("init.js", DIRECTORY))).toBe(true)
  })

  test("it declares server-write for the rpc it calls, and not servers", () => {
    // `Server.RpcAsync` is the only call here that needs a capability, and contract 1.21 puts it
    // under `server-write`; `"servers"` covers only `ctx.AddServerSource` and `Servers.Connect`,
    // which the entry never calls. Third-party plugins are default-deny, so an undeclared
    // capability is a refused call, and a declared extra one is a permission nobody asked for.
    expect(MANIFEST).toMatch(/^capabilities = \["server-write"\]$/mu)
    expect(MANIFEST).not.toMatch(/^capabilities = .*"servers"/mu)
  })

  test("it defines a window half, and requires nothing but the plugin API", () => {
    // The `require` handed to the evaluator throws for every other id: one dependency is the one
    // packaging mistake the host itself reports nowhere.
    const rig = window()
    expect(rig.toasts).toEqual([])
    rig.close()
  })
})

describe("what the window reads", () => {
  test("it asks the plugin's own rpc for the log, and listens for its notices", () => {
    const rig = window()
    // Both spellings are inlined (the entry cannot import them), so this is what keeps them from
    // drifting: the server's rpc namespace is `PLUGIN_ID` and its event is `NOTICE_EVENT_TYPE`.
    expect(rig.server.called).toEqual([[PLUGIN_ID, "pending"]])
    expect(rig.server.prefix).toBe(NOTICE_EVENT_TYPE)
    rig.close()
  })
})

describe("what the window shows", () => {
  test("an error is a toast and the notification the host shows when the window is out of front", () => {
    // One notice, two surfaces: the toast is what a window in front displays, and the host shows
    // the notification only while it is not (`NotificationsService.Notify`), so the pair is the
    // focused/unfocused rule without a focus boolean this contract does not offer.
    const rig = window()
    rig.deliver(notice())
    expect(rig.toasts).toEqual([
      {
        title: "Vibe Agent",
        description: "runtime.placeholder no runtime was found",
        variant: "error",
        duration: 20,
      },
    ])
    expect(rig.notifications).toEqual([
      { id: "error-1", title: "Vibe Agent", body: "runtime.placeholder no runtime was found", variant: "error" },
    ])
    rig.close()
  })

  test("a warning is the neutral tone, because it only costs a guarantee", () => {
    // The toast has no `warning`: `error` is for something that failed.
    const rig = window()
    rig.deliver(notice({ id: "warning-1", level: "warning", message: "containment.taskkill kill-on-close is not available" }))
    expect(rig.toasts).toEqual([
      {
        title: "Vibe Agent",
        description: "containment.taskkill kill-on-close is not available",
        variant: "default",
        duration: 8,
      },
    ])
    expect(rig.notifications).toEqual([
      {
        id: "warning-1",
        title: "Vibe Agent",
        body: "containment.taskkill kill-on-close is not available",
        variant: "default",
      },
    ])
    rig.close()
  })

  test("an info notice is the server's log line, and nothing here", () => {
    const rig = window()
    rig.deliver(notice({ id: "info-1", level: "info", message: "runtime.resolved /x/vibe-acp v3.2.0" }))
    expect(rig.toasts).toEqual([])
    expect(rig.notifications).toEqual([])
    rig.close()
  })

  test("a payload that is not a notice is dropped, not shown as undefined", () => {
    const rig = window()
    rig.deliver({ level: "error" })
    rig.deliver(undefined)
    rig.deliver({ ...notice(), at: "yesterday" })
    expect(rig.toasts).toEqual([])
    expect(rig.notifications).toEqual([])
    rig.close()
  })

  test("the replay is shown, and a notice that arrives twice is shown once", async () => {
    // The window starts after activation, so `pending` is the only way the server's log reaches
    // it; the same notice also arrives on the event stream, and the window shows one per id.
    const rig = window({ pending: async () => ({ ok: true, status: 200, json: { notices: [notice()] }, text: "" }) })
    await settled()
    expect(rig.toasts).toHaveLength(1)
    rig.deliver(notice())
    expect(rig.toasts).toHaveLength(1)
    expect(rig.notifications).toHaveLength(1)
    rig.close()
  })

  test("a server that cannot answer costs the replay, not the subscription", async () => {
    const rig = window({ pending: async () => Promise.reject(new Error("the rpc was never registered")) })
    await settled()
    rig.deliver(notice())
    expect(rig.toasts).toHaveLength(1)
    rig.close()
  })

  test("an answer without the log is not a replay: the next touch asks again and shows the log once", async () => {
    // A window can load before the server half registers `pending`, and the host answers a missing
    // method with a `404` rather than a rejection. A window that kept that server as replayed
    // would never show its log, so an unusable answer has to be forgotten like a rejection.
    const rig = window({
      pending: async (call) =>
        call === 1
          ? { ok: false, status: 404, text: "" }
          : { ok: true, status: 200, json: { notices: [notice()] }, text: "" },
    })
    await settled()
    expect(rig.toasts).toEqual([])

    // The stream's own notice arrives on the touch that asks again, before that answer lands.
    rig.deliver(notice({ id: "error-2", message: "discovery.failed stopped" }))
    await settled()

    expect(rig.server.called).toEqual([[PLUGIN_ID, "pending"], [PLUGIN_ID, "pending"]])
    expect(rig.toasts).toEqual([
      errorToast("discovery.failed stopped"),
      errorToast("runtime.placeholder no runtime was found"),
    ])
    rig.close()
  })
})

describe("a change of server", () => {
  test("the log of the server this window now works with is replayed", async () => {
    // The host points the window at another server when the tab it shows belongs to one, and a
    // log replayed from the first is not that server's log. The key is what moves the replay, and
    // the ids already shown survive the move, so the second log adds only what is new.
    const rig = window({
      pending: async (call) =>
        call === 1
          ? { ok: true, status: 200, json: { notices: [] }, text: "" }
          : {
              ok: true,
              status: 200,
              json: { notices: [notice({ id: "error-2", message: "discovery.failed stopped" })] },
              text: "",
            },
    })
    await settled()
    expect(rig.server.called).toHaveLength(1)

    rig.change("ssh:other")
    await settled()

    expect(rig.server.called).toEqual([[PLUGIN_ID, "pending"], [PLUGIN_ID, "pending"]])
    expect(rig.toasts).toEqual([errorToast("discovery.failed stopped")])
    rig.close()
  })

  test("a server the window is already listening to is not asked twice", async () => {
    const rig = window()
    await settled()
    rig.change("local")
    await settled()
    expect(rig.server.called).toHaveLength(1)
    rig.close()
  })
})

describe("teardown", () => {
  test("a window whose signal aborted shows nothing, even for a replay that lands after it", async () => {
    // The host aborts the plugin's signal when it is disabled or reloaded, which can happen
    // before a `pending` answer arrives: that answer must land on a window that is already gone.
    const rig = window({ pending: async () => ({ ok: true, status: 200, json: { notices: [notice()] }, text: "" }) })
    rig.abort()
    await settled()
    rig.deliver(notice({ id: "error-2", message: "discovery.failed stopped" }))
    expect(rig.toasts).toEqual([])
    expect(rig.notifications).toEqual([])
    rig.close()
  })
})
