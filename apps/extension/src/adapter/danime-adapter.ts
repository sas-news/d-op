import { partInfoUrl } from "../../../../packages/shared/src/origins"

// ws010105Data has no `duration` on the live site; the length is
// `partMeasureSecond` (verified 2026-12-30). Contract: chapters array required,
// length optional (domain/range.ts falls back to the last chapter end).
type PlayerData = {
  readonly chapters?: readonly unknown[]
  readonly partId?: unknown
  /** Episode length in seconds — present as soon as the chapters are. */
  readonly partMeasureSecond?: unknown
}
type Chapter = {
  readonly startMs: number
  readonly endMs: number
  readonly type?: string | undefined
}
type Player = {
  readonly jump?: unknown
  goNext?: unknown
  procEndedEvent?: unknown
  readonly ws010105Data?: unknown
  sentPauseResumeTimerId?: unknown
}
type Video = {
  currentTime: number
  paused: boolean
  /** HTMLVideoElement.duration — NaN until metadata is ready. */
  readonly duration?: number
  play: () => Promise<void>
  pause: () => void
}
type Timer = number
type NativeMethod = (this: unknown, ...args: readonly unknown[]) => unknown
const MAX_TIME_MS = 86_400_000
type AdapterOptions = {
  readonly getVc: () => unknown
  readonly getVideo: () => Video | undefined
  readonly origin?: string
  readonly now?: () => number
  readonly getNextButton?: () =>
    | { readonly disabled: boolean; readonly click: () => void }
    | undefined
  readonly setTimer?: (callback: () => void, ms: number) => Timer
  readonly clearTimer?: (timer: Timer) => void
}
export type AdapterResult =
  | { readonly kind: "ok" }
  | { readonly kind: "missing-player" }
  | {
      readonly kind: "command-failed"
      readonly command: "PLAY" | "PAUSE" | "SEEK" | "GO_NEXT" | "LOAD_PART"
    }
  | { readonly kind: "disposed" }
export type ChapterResult =
  | {
      readonly kind: "ready"
      readonly chapters: readonly Chapter[]
      readonly durationMs: number | undefined
      /** ws010105Data.partId — episode identity for change detection. */
      readonly partId: string | undefined
    }
  | { readonly kind: "unavailable" }
  | { readonly kind: "disposed" }

function isNativeMethod(value: unknown): value is NativeMethod {
  return typeof value === "function"
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** Stopping d-OP and closing the window happen back to back; a report sent in
 *  between is still about the OP, not about real viewing. */
const RESUME_RELEASE_GRACE_MS = 15_000

/** Resume position from the untouched API response. ws010105Data.resumePoint is
 *  no good: the native player zeroes it when it moves to a next episode. */
function serverResumeSeconds(player: Record<string, unknown>): number {
  const response = player["ws010105Response"]
  const data = record(response) ? response["data"] : undefined
  const milliseconds = record(data) ? Number(data["resumePoint"]) : 0
  return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds / 1000 : 0
}

export function createDAnimeAdapter(options: AdapterOptions) {
  const timers = new Set<Timer>()
  const setTimer = options.setTimer ?? ((callback, ms) => window.setTimeout(callback, ms))
  const clearTimer = options.clearTimer ?? ((timer) => window.clearTimeout(timer))
  let disposed = false
  let originalGoNext: ((...args: readonly unknown[]) => unknown) | undefined
  let originalProcEnded: ((...args: readonly unknown[]) => unknown) | undefined
  let hookedPlayer: Player | undefined
  let resumeHeld = false
  let resumeReleasedAt = Number.NEGATIVE_INFINITY
  let restoreResume: (() => void) | undefined
  const now = options.now ?? (() => Date.now())

  function readChapters(): ChapterResult {
    if (disposed) return { kind: "disposed" }
    const player = options.getVc()
    if (!record(player) || !record(player["ws010105Data"])) return { kind: "unavailable" }
    const data = player["ws010105Data"] as PlayerData
    const rawPartId = data["partId"]
    const partId =
      typeof rawPartId === "string" && rawPartId !== ""
        ? rawPartId
        : typeof rawPartId === "number" && Number.isFinite(rawPartId)
          ? String(rawPartId)
          : undefined
    // Some episodes carry no chapters at all. With a partId the data is loaded
    // and simply has none — custom ranges must still play there.
    const source = data["chapters"] ?? (partId === undefined ? undefined : [])
    if (!Array.isArray(source)) return { kind: "unavailable" }
    const chapters: Chapter[] = []
    for (const item of source) {
      if (!record(item)) return { kind: "unavailable" }
      const start = item["start"]
      const end = item["end"]
      if (
        typeof start !== "number" ||
        typeof end !== "number" ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start
      )
        return { kind: "unavailable" }
      const type = item["type"]
      chapters.push({
        startMs: start,
        endMs: end,
        type: typeof type === "string" ? type : undefined,
      })
    }
    const seconds = Number(data["partMeasureSecond"])
    const durationMs =
      Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : undefined
    return { kind: "ready", chapters, durationMs, partId }
  }

  function seek(timeMs: number): AdapterResult {
    if (disposed) return { kind: "disposed" }
    if (!Number.isSafeInteger(timeMs) || timeMs < 0 || timeMs > MAX_TIME_MS)
      return { kind: "command-failed", command: "SEEK" }
    const seconds = timeMs / 1000
    const player = options.getVc()
    if (record(player) && typeof player["jump"] === "function") {
      try {
        player["jump"](seconds)
        return { kind: "ok" }
      } catch {
        return { kind: "command-failed", command: "SEEK" }
      }
    }
    const video = options.getVideo()
    if (!video) return { kind: "missing-player" }
    try {
      video.currentTime = seconds
      return { kind: "ok" }
    } catch {
      return { kind: "command-failed", command: "SEEK" }
    }
  }

  async function play(): Promise<AdapterResult> {
    if (disposed) return { kind: "disposed" }
    const video = options.getVideo()
    if (!video) return { kind: "missing-player" }
    if (!video.paused) return { kind: "ok" }
    try {
      await video.play()
      return { kind: "ok" }
    } catch {
      return { kind: "command-failed", command: "PLAY" }
    }
  }

  function pause(): AdapterResult {
    if (disposed) return { kind: "disposed" }
    const video = options.getVideo()
    if (!video) return { kind: "missing-player" }
    try {
      video.pause()
      return { kind: "ok" }
    } catch {
      return { kind: "command-failed", command: "PAUSE" }
    }
  }

  function setAutoAdvanceBlocked(blocked: boolean): AdapterResult {
    if (disposed) return { kind: "disposed" }
    const player = options.getVc()
    if (!record(player)) return { kind: "missing-player" }
    const candidateGoNext = player["goNext"]
    const candidateProcEnded = player["procEndedEvent"]
    if (hookedPlayer && hookedPlayer !== player) {
      if (originalGoNext) hookedPlayer["goNext"] = originalGoNext
      if (originalProcEnded) hookedPlayer["procEndedEvent"] = originalProcEnded
      hookedPlayer = undefined
      originalGoNext = undefined
      originalProcEnded = undefined
    }
    if (!hookedPlayer) {
      hookedPlayer = player
      if (isNativeMethod(candidateGoNext)) originalGoNext = candidateGoNext
      if (isNativeMethod(candidateProcEnded)) originalProcEnded = candidateProcEnded
    }
    if (blocked) {
      if (originalGoNext) player["goNext"] = () => undefined
      if (originalProcEnded) player["procEndedEvent"] = () => undefined
    } else {
      if (originalGoNext) player["goNext"] = originalGoNext
      if (originalProcEnded) player["procEndedEvent"] = originalProcEnded
    }
    return { kind: "ok" }
  }

  function goNext(): AdapterResult {
    if (disposed) return { kind: "disposed" }
    const player = options.getVc()
    if (record(player) && typeof player["goNext"] === "function") {
      try {
        player["goNext"]()
        return { kind: "ok" }
      } catch {
        return { kind: "command-failed", command: "GO_NEXT" }
      }
    }
    const button = options.getNextButton?.()
    if (!button || button.disabled) return { kind: "missing-player" }
    try {
      button.click()
      return { kind: "ok" }
    } catch {
      return { kind: "command-failed", command: "GO_NEXT" }
    }
  }

  /**
   * Load another episode in the running player. The native "next episode" path
   * reads its target from ws010105Data.nextContentInfoUri, so pointing that at
   * any episode switches without a page reload — autoplay permission and
   * fullscreen survive (verified live 2026-12-30).
   */
  function loadPart(partId: string): AdapterResult {
    if (disposed) return { kind: "disposed" }
    const player = options.getVc()
    if (!record(player) || !record(player["ws010105Data"])) return { kind: "missing-player" }
    // goNext is a no-op while auto-advance is blocked — use the real one.
    const goNextNative =
      hookedPlayer === player && originalGoNext ? originalGoNext : player["goNext"]
    if (!isNativeMethod(goNextNative)) return { kind: "missing-player" }
    try {
      player["ws010105Data"]["nextContentInfoUri"] = partInfoUrl(options.origin ?? "", partId)
      goNextNative.call(player)
      return { kind: "ok" }
    } catch {
      return { kind: "command-failed", command: "LOAD_PART" }
    }
  }

  /**
   * Keep the account's resume position while d-OP plays ranges. The native
   * reports (start, pause, every 5 min, unload) still go out unchanged except
   * for the position, which stays the one the server returned for the episode.
   */
  function holdResumePoint(active: boolean): AdapterResult {
    if (disposed) return { kind: "disposed" }
    if (resumeHeld && !active) resumeReleasedAt = now()
    resumeHeld = active
    const player = options.getVc()
    if (!record(player)) return { kind: "missing-player" }
    if (restoreResume !== undefined) return { kind: "ok" }
    const original = player["updateResumePoint"]
    if (!isNativeMethod(original)) return { kind: "missing-player" }
    player["updateResumePoint"] = function (this: unknown, infoType: unknown, ...rest: unknown[]) {
      const [position, ...others] = rest
      const holding = resumeHeld || now() - resumeReleasedAt < RESUME_RELEASE_GRACE_MS
      return original.call(
        this,
        infoType,
        holding ? serverResumeSeconds(player) : position,
        ...others,
      )
    }
    restoreResume = () => {
      player["updateResumePoint"] = original
    }
    return { kind: "ok" }
  }

  function dispose(): AdapterResult {
    if (disposed) return { kind: "disposed" }
    disposed = true
    for (const timer of timers) clearTimer(timer)
    timers.clear()
    restoreResume?.()
    if (hookedPlayer) {
      if (originalGoNext) hookedPlayer["goNext"] = originalGoNext
      if (originalProcEnded) hookedPlayer["procEndedEvent"] = originalProcEnded
    }
    return { kind: "disposed" }
  }

  return {
    readChapters,
    seek,
    play,
    pause,
    setAutoAdvanceBlocked,
    goNext,
    loadPart,
    holdResumePoint,
    dispose,
    schedule: (callback: () => void, ms: number) => {
      if (!disposed) {
        const timer = setTimer(() => {
          timers.delete(timer)
          if (!disposed) callback()
        }, ms)
        timers.add(timer)
      }
    },
  }
}
