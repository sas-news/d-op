// Shared player runtime: dependency surface, mutable session context and the
// small helpers every flow uses (cookies, timers, transient persistence, video
// attach, seek readiness). Mode semantics are ported from content.js with
// generation/owner guards added (plan task 9; legacy defect #3).
import { PAGE_MESSAGE_SOURCE, type PageCommand } from "../../../../packages/shared/src/bridge"
import type {
  LocalPlaylist,
  TransientPlayback,
  TransientState,
} from "../../../../packages/shared/src/local-model"
import type { NamedRange } from "../domain/range"
import type { PublicLocalState } from "../storage/repository"
import {
  NATIVE_SKIP_COOKIE,
  PLAYER_URL_PARAM_KEYS,
  SEEK_ACCEPT_TOLERANCE_MS,
  SEEK_COOLDOWN_PLAYBACK_MS,
  SEEK_READY_DEADLINE_MS,
  SEEK_RETRY_MS,
  STARTUP_LOCK_ITEM_MS,
  STARTUP_LOCK_PLAYBACK_MS,
} from "./constants"
import type { EnforcedRange, PlayerModeKind, SameVideoRange } from "./enforcement"
import { computeSeekMarkers } from "./seek-ranges"
import {
  type ActivePlayback,
  mutateTransientState,
  toTransientPlayback,
  withOpEdMode,
  withOwnedPlaybackCleared,
} from "./transient-session"

/** Minimal video surface shared with the page DOM (never window.vc). */
export type PlayerVideo = {
  readonly currentTime: number
  readonly duration: number
  readonly readyState: number
  readonly paused: boolean
  readonly ended: boolean
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

export type PlayerStorage = {
  readonly readPublic: () => Promise<PublicLocalState>
  readonly readTransient: () => Promise<TransientState>
  readonly writeTransient: (state: TransientState) => Promise<unknown>
}

export type ModalButton = {
  readonly label: string
  readonly value: string
  readonly primary?: boolean
  readonly disabled?: boolean
}
/** Live modal DOM handed to `onReady` — used by the playlist picker to wire
 *  checkbox state into the primary button (content.js:1154-1160). `close`
 *  resolves the pending show() promise — body rows (e.g. copy-target pickers)
 *  resolve directly like footer buttons. */
export type ModalHandle = {
  readonly root: HTMLElement
  readonly panel: HTMLElement
  readonly close: (value: string | null) => void
}
export type ModalRequest = {
  readonly title: string
  readonly body: string
  /** Rich body node appended after `body` text (legacy bodyHtml/body node). */
  readonly bodyNode?: HTMLElement
  readonly buttons: readonly ModalButton[]
  /** Called after the modal is attached — wire live DOM before it settles. */
  readonly onReady?: (modal: ModalHandle) => void
  /** Backdrop click resolves null like Escape (default true, legacy parity). */
  readonly cancelOnBackdrop?: boolean
}

export type { NamedRange }

export type CustomDraft = {
  readonly startMs: number | null
  readonly endMs: number | null
  readonly name: string
}

/** Explicit mode machine — idle / playlist / op-ed / custom-preview. */
export type PlayerState =
  | { readonly mode: "idle" }
  | { readonly mode: "playlist"; readonly playback: ActivePlayback }
  | {
      readonly mode: "op-ed"
      readonly ranges: readonly NamedRange[]
      readonly rangeIndex: number
    }
  | {
      readonly mode: "custom-preview"
      readonly draft: CustomDraft
      readonly testing: boolean
    }

export type SeekMarker = {
  readonly startMs: number
  readonly endMs: number
  readonly label: string
  readonly active: boolean
}

export type PlayerUiSnapshot = {
  readonly mode: PlayerModeKind
  /** body.d-op-playlist-active — hides native prev/next (styles, legacy 183-186). */
  readonly playlistActive: boolean
  /** body.d-op-skip-hidden — hides native .skipUi in any active mode. */
  readonly skipUiHidden: boolean
  readonly controlsVisible: boolean
  readonly prevDisabled: boolean
  readonly nextDisabled: boolean
  readonly panelLabel: string
  readonly panelSub: string
  readonly panelMeta: string
  /** Seek-bar markers (legacy runUpdateSeekMarkers, content.js:1009-1065):
   *  chapters + stored playlist ranges for this partId + mode overlays. */
  readonly markers: readonly SeekMarker[]
  /** Marker color/active classes apply only when a mode owns the page
   *  (legacy canSeekColor — op-ed/custom-selecting/playlist, content.js:1031). */
  readonly markersColored: boolean
  /** Custom-preview bar visibility + draft (legacy showCustomRangeBar). */
  readonly customBar: {
    readonly visible: boolean
    readonly startMs: number | null
    readonly endMs: number | null
    readonly name: string
    readonly testing: boolean
  }
}

export type PlayerDeps = {
  readonly now: () => number
  readonly newOwnerToken: () => string
  readonly getVideo: () => PlayerVideo | undefined
  readonly sendPageCommand: (command: PageCommand) => void
  readonly storage: PlayerStorage
  readonly requestPlayer: (url: string) => Promise<unknown>
  /** Runs before another episode is loaded into this player. */
  readonly beforeOpenPart?: (partId: string) => Promise<void>
  readonly getCookie: (name: string) => string | null
  readonly setCookie: (name: string, value: string) => void
  readonly getOpEdSessionFlag: () => boolean
  readonly setOpEdSessionFlag: (active: boolean) => void
  readonly currentUrl: () => string
  readonly replaceUrl: (url: string) => void
  readonly schedule: (callback: () => void, ms: number) => unknown
  readonly cancelTimer: (timer: unknown) => void
  readonly showModal: (request: ModalRequest) => Promise<string | null>
  readonly render: (snapshot: PlayerUiSnapshot) => void
  readonly log?: (label: string, data?: unknown) => void
}

export type PlayerContext = {
  readonly deps: PlayerDeps
  state: PlayerState
  /** Bumped on every mode/part change; stale async work checks it. */
  generation: number
  readonly ownerToken: string
  chapters: readonly EnforcedRange[] | null
  /** Episode length reported with the chapters; null until they arrive. */
  durationMs: number | null
  partId: string | null
  playlistName: string
  /** Same-partId playlist items for seek retargeting + markers (content.js:243-246). */
  sameVideoItems: readonly (SameVideoRange & {
    readonly itemId: string
    readonly name: string
  })[]
  /** Every playlist's ranges stored for the current partId — the marker
   *  overlay's library half (content.js:925-948). Refreshed from the public
   *  snapshot on chapters arrival + storage changes (debounced). */
  libraryRanges: readonly NamedRange[]
  /** Ad-hoc 試聴 range from the add-modal picker. While set, enforcement uses
   *  it with the same "testing" treatment as custom-test, without changing the
   *  visible mode. Cleared when the picker closes or a real mode starts. */
  previewRange: NamedRange | null
  seekingStart: boolean
  cooldownUntil: number
  startupLockUntil: number
  lastActionAt: number
  lastPrevClickAt: number
  advancing: boolean
  /** Episode being loaded in place; enforcement waits until it arrives. */
  loadingPartId: string | null
  lastInteractionAt: number
  resumeHeld: boolean
  originalSkipCookie: string | null
  attachedVideo: PlayerVideo | null
  disposed: boolean
}

export function createContext(deps: PlayerDeps): PlayerContext {
  return {
    deps,
    state: { mode: "idle" },
    generation: 1,
    ownerToken: deps.newOwnerToken(),
    chapters: null,
    durationMs: null,
    partId: null,
    playlistName: "",
    sameVideoItems: [],
    libraryRanges: [],
    previewRange: null,
    seekingStart: false,
    cooldownUntil: 0,
    startupLockUntil: 0,
    lastActionAt: 0,
    lastPrevClickAt: 0,
    advancing: false,
    loadingPartId: null,
    lastInteractionAt: deps.now(),
    resumeHeld: false,
    originalSkipCookie: null,
    attachedVideo: null,
    disposed: false,
  }
}

export function alive(ctx: PlayerContext, generation: number): boolean {
  return !ctx.disposed && ctx.generation === generation
}

export function sendCommand(ctx: PlayerContext, command: PageCommand): void {
  ctx.deps.sendPageCommand(command)
}

export function currentPartId(ctx: PlayerContext): string | null {
  try {
    return new URL(ctx.deps.currentUrl()).searchParams.get("partId")
  } catch {
    return null
  }
}

/** Ranges currently enforced for the active mode (legacy targetRanges). */
export function enforcedRanges(ctx: PlayerContext): readonly EnforcedRange[] {
  // Modal 試聴 takes precedence: it must be treated like custom-test even while
  // an underlying playlist/op-ed mode is active.
  if (ctx.previewRange !== null) {
    return [{ startMs: ctx.previewRange.startMs, endMs: ctx.previewRange.endMs }]
  }
  const state = ctx.state
  switch (state.mode) {
    case "playlist": {
      const range = state.playback.item.range
      return range === null ? [] : [{ startMs: range.start, endMs: range.end }]
    }
    case "op-ed":
      return state.ranges
    case "custom-preview":
      return state.testing &&
        state.draft.startMs !== null &&
        state.draft.endMs !== null &&
        state.draft.startMs < state.draft.endMs
        ? [{ startMs: state.draft.startMs, endMs: state.draft.endMs }]
        : []
    case "idle":
      return []
  }
}

/** Port of setNativeSkip/resetNativeSkip (content.js:122-138). */
export function setNativeSkip(ctx: PlayerContext, enabled: boolean, blockAutoAdvance = true): void {
  if (ctx.originalSkipCookie === null) {
    ctx.originalSkipCookie = ctx.deps.getCookie(NATIVE_SKIP_COOKIE) ?? "1"
  }
  ctx.deps.setCookie(NATIVE_SKIP_COOKIE, enabled ? ctx.originalSkipCookie : "0")
  if (!enabled && blockAutoAdvance)
    sendCommand(ctx, { source: PAGE_MESSAGE_SOURCE, type: "BLOCK_AUTO_ADVANCE" })
}

/** Playing ranges must not move the account's resume position. */
export function holdResumePoint(ctx: PlayerContext, active: boolean): void {
  if (ctx.resumeHeld === active) return
  ctx.resumeHeld = active
  sendCommand(ctx, { source: PAGE_MESSAGE_SOURCE, type: "HOLD_RESUME_POINT", active })
}

export function resetNativeSkip(ctx: PlayerContext): void {
  holdResumePoint(ctx, false)
  if (ctx.originalSkipCookie !== null) {
    ctx.deps.setCookie(NATIVE_SKIP_COOKIE, ctx.originalSkipCookie)
    ctx.originalSkipCookie = null
  }
  sendCommand(ctx, { source: PAGE_MESSAGE_SOURCE, type: "UNBLOCK_AUTO_ADVANCE" })
}

export async function persistPlayback(ctx: PlayerContext, playlist: LocalPlaylist): Promise<void> {
  if (ctx.state.mode !== "playlist") return
  const generation = ctx.generation
  const write = toTransientPlayback(
    ctx.state.playback,
    playlist,
    { token: ctx.ownerToken, generation },
    ctx.deps.now(),
  )
  if (write.kind !== "ok") {
    ctx.deps.log?.("persist-playback-unresolved", { playlistId: playlist.id })
    return
  }
  const playback: TransientPlayback = write.playback
  await mutateTransientState(
    () => ctx.deps.storage.readTransient(),
    (state) => ctx.deps.storage.writeTransient(state),
    (current) => ({ ...current, playback }),
  )
}

/** Clear playback only when this tab owns it — never another owner's state. */
export async function clearOwnedPlayback(ctx: PlayerContext): Promise<void> {
  await mutateTransientState(
    () => ctx.deps.storage.readTransient(),
    (state) => ctx.deps.storage.writeTransient(state),
    (current) => withOwnedPlaybackCleared(current, ctx.ownerToken),
  )
}

export async function setOpEdTransient(ctx: PlayerContext, active: boolean): Promise<void> {
  const now = ctx.deps.now()
  await mutateTransientState(
    () => ctx.deps.storage.readTransient(),
    (state) => ctx.deps.storage.writeTransient(state),
    (current) => withOpEdMode(current, active, now),
  )
}

/**
 * Seek once metadata is ready (or immediately when readyState>=1) and retry
 * every second until the position is right: the player drops a seek now and then
 * while it is still starting up (seen live). There is no deadline on
 * metadata: DRM setup can take many seconds, and starting playback early shows
 * the wrong part of the episode. A stale generation drops the pending seek.
 */
export function seekToStartWhenReady(
  ctx: PlayerContext,
  startMs: number,
  onReady: () => void,
): void {
  const generation = ctx.generation
  const video = ctx.deps.getVideo()
  if (!video) {
    if (alive(ctx, generation)) onReady()
    return
  }
  const deadline = ctx.deps.now() + SEEK_READY_DEADLINE_MS
  let settled = false
  let retry: unknown
  // A little past the start still counts: playback may already be running.
  const landed = (): boolean => {
    const offset = video.currentTime * 1000 - startMs
    return offset > -SEEK_ACCEPT_TOLERANCE_MS && offset < SEEK_RETRY_MS + SEEK_ACCEPT_TOLERANCE_MS
  }
  const finish = (): void => {
    settled = true
    ctx.deps.cancelTimer(retry)
    video.removeEventListener("seeked", check)
    if (alive(ctx, generation)) onReady()
  }
  const send = (): void => {
    sendCommand(ctx, { source: PAGE_MESSAGE_SOURCE, type: "SEEK", timeMs: startMs })
    retry = ctx.deps.schedule(() => {
      if (settled) return
      if (!alive(ctx, generation) || landed() || ctx.deps.now() >= deadline) finish()
      else send()
    }, SEEK_RETRY_MS)
  }
  function check(): void {
    if (!settled && (landed() || !alive(ctx, generation))) finish()
  }
  const doSeek = (): void => {
    if (!alive(ctx, generation)) return
    video.addEventListener("seeked", check)
    send()
  }
  if (video.readyState >= 1 && video.duration) {
    doSeek()
    return
  }
  const onMetadata = (): void => {
    video.removeEventListener("loadedmetadata", onMetadata)
    doSeek()
  }
  video.addEventListener("loadedmetadata", onMetadata)
}

/** Apply the playback-start cooldowns (content.js:247-260). */
export function armPlaybackStart(ctx: PlayerContext, sameEpisode: boolean): void {
  const now = ctx.deps.now()
  ctx.cooldownUntil = now + SEEK_COOLDOWN_PLAYBACK_MS
  ctx.seekingStart = true
  ctx.lastActionAt = 0
  ctx.startupLockUntil = now + (sameEpisode ? STARTUP_LOCK_ITEM_MS : STARTUP_LOCK_PLAYBACK_MS)
}

const EMPTY_BAR = {
  visible: false,
  startMs: null,
  endMs: null,
  name: "",
  testing: false,
} as const

/** Build the render snapshot — ports updatePlaylistUI/showTopRightPanel state
 *  (content.js:747-786, 799-864). Native prev/next hide only under
 *  playlistActive; .skipUi hides under any active mode. Markers come from
 *  computeSeekMarkers: chapters + stored library ranges + mode overlays,
 *  labeled like getSeekRanges (content.js:887-949). */
export function playerUiSnapshot(ctx: PlayerContext): PlayerUiSnapshot {
  const state = ctx.state
  const markers = computeSeekMarkers({
    mode: state.mode,
    state,
    chapters: ctx.chapters,
    libraryRanges: ctx.libraryRanges,
    durationMs: ctx.durationMs,
  })
  const base = {
    skipUiHidden: state.mode !== "idle",
    markers,
    markersColored: state.mode !== "idle",
  }
  switch (state.mode) {
    case "playlist": {
      const playback = state.playback
      const position = playback.order.indexOf(playback.currentItemId)
      return {
        ...base,
        mode: "playlist",
        playlistActive: true,
        controlsVisible: true,
        prevDisabled: position <= 0,
        nextDisabled: position >= playback.order.length - 1,
        panelLabel: playback.item.range?.name ?? "範囲",
        panelSub: playback.mode === "shuffle" ? `SHUFFLE - ${ctx.playlistName}` : ctx.playlistName,
        panelMeta: `${position + 1} / ${playback.order.length}`,
        customBar: EMPTY_BAR,
      }
    }
    case "op-ed":
      return {
        ...base,
        mode: "op-ed",
        playlistActive: false,
        controlsVisible: false,
        prevDisabled: true,
        nextDisabled: true,
        panelLabel: "OP/ED",
        panelSub: "",
        panelMeta: "",
        customBar: EMPTY_BAR,
      }
    case "custom-preview":
      return {
        ...base,
        mode: "custom-preview",
        playlistActive: false,
        controlsVisible: false,
        prevDisabled: true,
        nextDisabled: true,
        panelLabel: state.draft.name || "CUSTOM",
        panelSub: "",
        panelMeta: "",
        customBar: {
          visible: true,
          startMs: state.draft.startMs,
          endMs: state.draft.endMs,
          name: state.draft.name,
          testing: state.testing,
        },
      }
    case "idle":
      return {
        ...base,
        mode: "idle",
        playlistActive: false,
        controlsVisible: false,
        prevDisabled: true,
        nextDisabled: true,
        panelLabel: "",
        panelSub: "",
        panelMeta: "",
        customBar: EMPTY_BAR,
      }
  }
}

export function renderPlayerUi(ctx: PlayerContext): void {
  ctx.deps.render(playerUiSnapshot(ctx))
}

/**
 * Port of clearPlaylistState (content.js:140-159): restore the native skip
 * cookie, unblock auto-advance, clear owned playback + op-ed intent, strip dop*
 * URL params, return to idle. Owner-guarded: only clears transient playback
 * written by this tab's ownerToken.
 */
export async function stopPlayback(ctx: PlayerContext): Promise<void> {
  ctx.generation += 1
  resetNativeSkip(ctx)
  ctx.state = { mode: "idle" }
  ctx.loadingPartId = null
  ctx.sameVideoItems = []
  ctx.playlistName = ""
  ctx.previewRange = null
  ctx.seekingStart = false
  ctx.cooldownUntil = 0
  ctx.lastActionAt = 0
  ctx.startupLockUntil = 0
  try {
    await clearOwnedPlayback(ctx)
    await setOpEdTransient(ctx, false)
  } catch (error) {
    ctx.deps.log?.("transient-clear-failed", error)
  }
  ctx.deps.setOpEdSessionFlag(false)
  ctx.deps.replaceUrl(stripUrl(ctx.deps.currentUrl()))
  renderPlayerUi(ctx)
}

function stripUrl(href: string): string {
  try {
    const url = new URL(href)
    for (const key of PLAYER_URL_PARAM_KEYS) url.searchParams.delete(key)
    return url.toString()
  } catch {
    return href
  }
}
