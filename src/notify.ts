// One notice, two readings (ARCHITECTURE §3.11).
//
// A warning or an error says the same thing twice: a line in the host's log — what a support
// report is read out of, and the only reading that survives a TUI that was not running — and a
// toast on whichever surface can show one. `info` is a log line only: a notice that nothing is
// wrong with must not interrupt a session.
//
// A repeat of the same notice at the same level is dropped. Discovery fails once per activation
// and again on every refresh, and a session that kept re-raising the same sentence would bury
// the first line that explained it.
//
// What this process accepts also goes to a sink, which is how the server part keeps its log and
// tells the surfaces that are listening (§3.10). The notice the sink receives is the one §3.10
// defines, so the line, the toast and the event describe one thing.
//
// The surface is the shape OpenCode's own toast takes (§3.10,
// `@opencode/plugin/dist/tui/context.d.ts`, `ToastOptions`): a title, the message, a variant from
// that union, and a duration in milliseconds. Nothing here knows where the toast goes, so a fake
// surface is the whole rig a test needs.

import {
  NOTICE_DURATION,
  NOTICE_TITLE,
  SURFACED,
  notice,
  remember,
  type Notice,
  type NoticeLevel,
} from "./notices.ts"

/** What a surface that shows a notice takes, structurally OpenCode's own `ToastOptions`. */
export interface ToastOptions {
  readonly title?: string
  readonly message: string
  readonly variant?: NoticeLevel
  readonly duration?: number
}

/** Where a toast goes. The TUI's `ui.toast` is one; a test's array is another. */
export interface ToastSurface {
  show(options: ToastOptions): void
}

/** What one notice says besides its level and message. */
export interface NoticeOptions {
  /**
   * The log line, when it has to say more than the surfaced sentence does — the event code a
   * report is grepped by, in front of the message a user reads. Absent is the message itself.
   * `false` writes no line at all: a command's answer is what the surfaces show, and the
   * failure it reports is a line discovery already wrote (§3.7, §3.11).
   */
  readonly line?: string | false
  /**
   * Whether this call is its own notice even when an earlier one said the same words: a
   * command's answer is about the run that just happened, so it reports every time (§3.7).
   * Every other notice keeps the dedupe, which is what leaves one line per reason (§3.11).
   */
  readonly again?: boolean
}

export interface NotifierOptions {
  /** Absent where this process has no surface: the server part has none (§3.10). */
  readonly surface?: ToastSurface
  /** Where the log line goes; stderr by default, which the host's server log captures. */
  readonly write?: (line: string) => void
  /** Called once per accepted notice, after the log line, and before the surface sees it. */
  readonly sink?: (notice: Notice) => void
}

export class Notifier {
  readonly #surface: ToastSurface | undefined
  readonly #write: (line: string) => void
  readonly #sink: ((notice: Notice) => void) | undefined
  readonly #seen = new Set<string>()
  /** How many answers this activation has raised: what tells two of the same instant apart (§3.7). */
  #answers = 0

  constructor(options: NotifierOptions = {}) {
    this.#surface = options.surface
    this.#write = options.write ?? ((line) => console.error(line))
    this.#sink = options.sink
  }

  /**
   * Whether this notice was the first of its kind. A repeat is not written, not sunk and not
   * shown: the first one already said it, and §3.11 answers for exactly one line per reason.
   * An answer is not a repeat of anything, so it is sunk and shown every time — and written
   * unless the caller asked for no line, which is how a command's answer reaches the surfaces
   * without writing a second line for a failure discovery already logged (§3.7).
   *
   * This never throws. The surface and the sink belong to other parts of the host — a toast
   * raised from a disposed TUI, or an emit from an rpc that was torn down, must cost the log
   * line nothing and never fail the turn that reported a real problem (§2.4).
   */
  notify(level: NoticeLevel, message: string, options: NoticeOptions = {}): boolean {
    const repeated = options.again === true
    const entry = repeated ? this.#answer(level, message) : notice(level, message)
    if (!repeated && !this.#accept(entry.id)) return false
    if (options.line !== false) this.#write(`[vibe-agent] ${options.line ?? message}`)
    this.#emit(entry)
    this.#toast(NOTICE_TITLE, level, message)
    return true
  }

  /**
   * Shows a notice another process already wrote: its log line and its event were that
   * process's, so only the surface is left. It shares the dedupe with `notify`, which is what
   * keeps one problem from toasting twice in different words when a surface replays the
   * server's log and also reads the same facts itself (§3.10).
   */
  show(entry: Notice): boolean {
    if (!this.#accept(entry.id)) return false
    this.#toast(entry.title, entry.level, entry.message)
    return true
  }

  /** Records the notice if it is news. The key is the notice's own id (§3.11). */
  #accept(id: string): boolean {
    return remember(this.#seen, id)
  }

  /**
   * A notice that is news every time it is raised. Its id carries the instant it was raised
   * and a count, so the log keeps it and every surface shows it: the id a repeat is
   * recognised by would otherwise drop it here, in the log and in the TUI alike. The count
   * alone is not enough, because a surface's shown-set outlives this activation (§3.7).
   */
  #answer(level: NoticeLevel, message: string): Notice {
    this.#answers += 1
    const entry = notice(level, message)
    return { ...entry, id: `${entry.id}.${entry.at}.${this.#answers}` }
  }

  #emit(entry: Notice): void {
    if (this.#sink === undefined) return
    try {
      this.#sink(entry)
    } catch {
      // The line above is written and cannot fail. A surface or an event that went away
      // mid-notice is not the notice's problem.
    }
  }

  /** A toast, for the levels worth interrupting a session for; a no-op without a surface. */
  #toast(title: string, level: NoticeLevel, message: string): void {
    if (!SURFACED.has(level)) return
    const surface = this.#surface
    if (surface === undefined) return
    try {
      surface.show({ title, message, variant: level, duration: NOTICE_DURATION[level] })
    } catch {
      // The line above is the reading that cannot fail.
    }
  }
}
