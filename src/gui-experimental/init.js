// The desktop app's entrypoint (ARCHITECTURE §3.10, §3.11).
//
// A Psychoscript GUI plugin: `plugin.toml` names this file as its window half, and the host
// evaluates it once per window with `@opencode/plugin` in scope (`plugin.defineWindow`, contract
// 1.21). So this is plain JavaScript with no build step and no other `require` — the contract
// §3.10 defines is inlined — and it touches only what a window half is given: the plugin's rpc on
// the server it works with, the toast surface, and the notifications the host shows.
//
// A notice is a toast in the window and a system notification the host shows while that window is
// not in front (`NotificationsService.Notify`, "Shows a notification when the window is not in
// front"), which is what a user who is somewhere else needs, and the host shows one per id across
// every window. That call is also why nothing here reads a focus boolean: 1.21 publishes none for
// a window — `Editor.Focused` is a text field's, `Layout.RegionFocused` is the side region's, and
// `App.VisibilityChanged` is hide/minimize rather than focus — and the host already applies the
// rule when it decides whether to show the notification. Nothing is shown for an `info` notice:
// the server already wrote that line, and nothing is wrong with it.

const plugin = require("@opencode/plugin")

/** The id the server part registers its rpc under, and the bus prefix its events carry. */
const PLUGIN_ID = "opencode-vibe-agent"
const NOTICE_EVENT = `rpc.${PLUGIN_ID}.notice`

/** The three things a notice can be, and the two worth interrupting someone for. */
const LEVELS = ["info", "warning", "error"]
const SURFACED = ["warning", "error"]

/** The title a notice carries when it does not bring one. */
const TITLE = "Vibe Agent"

/** How long a toast stays up, in seconds: the unit this host takes. An error holds longer. */
const DURATION = { warning: 8, error: 20 }

/**
 * The toast tone and the notification tone for one level. The window's toast has no `warning`:
 * `error` is for something that failed, and a warning that only costs a guarantee is `default`.
 */
const VARIANT = { warning: "default", error: "error" }

/** Whether a value is a plain object: what every shape below starts with. */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The level of a notice, or null when the value is not one. */
function levelOf(value) {
  return typeof value === "string" && LEVELS.includes(value) ? value : null
}

/**
 * Whether a value is a whole notice, as the event and the replay carry one. The bus delivers what
 * the server published without validating it here, so this is the only check between an unexpected
 * payload and a toast that says `undefined`.
 */
function isNotice(value) {
  if (!isObject(value)) return false
  if (typeof value.id !== "string" || value.id.length === 0) return false
  if (levelOf(value.level) === null) return false
  if (typeof value.title !== "string" || typeof value.message !== "string") return false
  return typeof value.at === "number" && Number.isFinite(value.at)
}

/** The toast this level earns, or null for a level that is a log line only. */
function toastFor(notice) {
  const variant = VARIANT[notice.level]
  if (variant === undefined) return null
  return {
    title: notice.title.length > 0 ? notice.title : TITLE,
    description: notice.message,
    variant,
    duration: DURATION[notice.level],
  }
}

/** The system notification this level earns, or null for a level that is a log line only. */
function notificationFor(notice) {
  const variant = VARIANT[notice.level]
  if (variant === undefined) return null
  return {
    id: notice.id,
    title: notice.title.length > 0 ? notice.title : TITLE,
    body: notice.message,
    variant,
  }
}

/**
 * Runs once per window. Shows what the server already reported, then every notice after that, on
 * both surfaces this window has — the toast it displays, and the notification the host shows while
 * it is not in front. The same notice is shown once, however many times it arrives, because one
 * log replayed after activation and one event that arrived while the replay was in flight describe
 * one problem.
 *
 * The server is read from `ctx` at every use, never captured out of it: `Server` targets whichever
 * server the window works with now, and switching a tab to another server's session moves it. The
 * stream follows that move on its own; the log does not, so `Servers` is what announces it.
 */
module.exports = plugin.defineWindow((ctx) => {
  const toast = ctx.GetService("Toast")
  const notifications = ctx.GetService("Notifications")
  const server = ctx.GetService("Server")
  const servers = ctx.GetService("Servers")
  const shown = new Set()

  /** The host aborts this signal when the plugin is disabled or reloaded. */
  const stopped = () => task.signal.aborted === true

  const present = (notice) => {
    if (stopped() || !isNotice(notice)) return
    if (!SURFACED.includes(notice.level)) return
    if (shown.has(notice.id)) return
    shown.add(notice.id)
    const pendingToast = toastFor(notice)
    if (pendingToast !== null) toast.Show(pendingToast)
    const pendingNotification = notificationFor(notice)
    if (pendingNotification !== null) notifications.Notify(pendingNotification)
  }

  /** The key of the server whose log this window has already asked for. */
  let replayedFor

  /**
   * Asks the server this window works with now for its log, once per server. Not awaited: a
   * setup is synchronous, and the host shows what resolves whenever it resolves. A server that
   * cannot answer costs the replay, not the stream — it is asked again on the next touch.
   */
  const replay = () => {
    if (stopped()) return
    const key = servers.Current()
    if (key === null || key === undefined || key === replayedFor) return
    replayedFor = key
    /**
     * The registration this build expected may be absent, or the server may be restarting: the
     * stream stays, and the next notice or server change asks again. The answer is what is
     * forgotten, and only while it is still this server's, so a rejection or a `404` for the
     * server the window has since left does not ask the one it works with now a second time.
     */
    const forget = () => {
      if (replayedFor === key) replayedFor = undefined
    }
    server.RpcAsync(PLUGIN_ID, "pending").then(
      (answer) => {
        const notices =
          isObject(answer) && answer.ok === true && isObject(answer.json) ? answer.json.notices : undefined
        if (!Array.isArray(notices)) return forget()
        for (const notice of notices) present(notice)
      },
      forget,
    )
  }

  server.OnEvent(NOTICE_EVENT).Connect((event) => {
    // A server this window has not replayed yet answers on the frame this arrives on, so the
    // notice is not shown before the log it belongs to.
    replay()
    present(event === undefined ? undefined : event.data)
  })

  // A window that switches to another server replays that server's log: the stream moves with it,
  // and a log replayed from the previous one is not this server's log.
  servers.Changed.Connect(() => replay())

  replay()
})
