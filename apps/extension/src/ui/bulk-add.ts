// "まとめて追加" on a work page: collect the OP/ED ranges of many episodes into
// a playlist. d-Anime only reveals ranges through the player API, and every
// call marks that episode as watched — so unwatched episodes need an explicit
// acknowledgement, and the already-watched ones are the default.
import type { LocalItem } from "../../../../packages/shared/src/local-model"
import { PLAYBACK_URL_PATH } from "../../../../packages/shared/src/origins"
import { addItem, createPlaylist } from "../domain/playlist"
import { nameSkipRanges } from "../domain/range"
import type { ModalHost } from "../player/modal"
import type { ModalHandle } from "../player/runtime"
import type { CommandReply, PublicLocalState } from "../storage/repository"
import { isSystemPlaylist } from "./format"
import { runMutation } from "./run-mutation"
import type { ChapterFetchResult } from "./store-page"

/** Pause between episodes; this is a favour to d-Anime, not a race. */
const EPISODE_GAP_MS = 700
/** Give up when the API stops answering (logged out, changed, blocked). */
const MAX_FAILURES_IN_A_ROW = 3

export type BulkEpisode = {
  readonly partId: string
  readonly number: string
  readonly title: string
}
export type BulkWork = { readonly title: string; readonly episodes: readonly BulkEpisode[] }

export type BulkAddDeps = {
  readonly modal: ModalHost
  readonly origin: () => string
  readonly readPublic: () => Promise<PublicLocalState>
  readonly dispatch: Parameters<typeof runMutation>[0]["dispatch"]
  readonly fetchChapters: (partId: string) => Promise<ChapterFetchResult>
  /** Watched episode ids, or null when that cannot be determined. */
  readonly fetchViewed: (partIds: readonly string[]) => Promise<ReadonlySet<string> | null>
  readonly beforeOpen: (partIds: readonly string[]) => Promise<void>
  readonly afterOpen: (partId: string) => Promise<unknown>
  readonly sleep: (ms: number) => Promise<void>
  readonly newId: () => string
}

export function readBulkWork(doc: Document): BulkWork {
  const seen = new Set<string>()
  const episodes: BulkEpisode[] = []
  for (const row of doc.querySelectorAll<HTMLElement>(".itemModule")) {
    const href = row.querySelector("a[href*='partId=']")?.getAttribute("href")
    const partId =
      href === null || href === undefined
        ? null
        : URL.parse(href, "https://animestore.docomo.ne.jp")?.searchParams.get("partId")
    if (partId === null || partId === undefined || seen.has(partId)) continue
    seen.add(partId)
    episodes.push({
      partId,
      number: row.querySelector(".number")?.textContent?.trim() ?? "",
      title: row.querySelector("h3")?.textContent?.trim() ?? "",
    })
  }
  const heading = doc.querySelector("h1")?.textContent?.trim() ?? ""
  return { title: heading.replace(/（全\d+話）$/, "").trim(), episodes }
}

type Choice = {
  readonly names: ReadonlySet<string>
  readonly episodes: readonly BulkEpisode[]
  readonly playlistId: string | null
  readonly newName: string
}

function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  if (text !== "") node.textContent = text
  if (className !== "") node.className = className
  return node
}

function option(doc: Document, type: "checkbox" | "radio", label: string, checked: boolean) {
  const wrapper = element(doc, "label", "", "d-op-bulk-option")
  const input = element(doc, "input")
  input.type = type
  input.checked = checked
  if (type === "radio") input.name = "dopBulkScope"
  wrapper.append(input, label)
  return { wrapper, input }
}

async function choose(
  doc: Document,
  deps: BulkAddDeps,
  work: BulkWork,
  viewed: ReadonlySet<string> | null,
): Promise<Choice | null> {
  const state = await deps.readPublic()
  const watched = work.episodes.filter((episode) => viewed?.has(episode.partId) === true)
  const unwatched = work.episodes.length - watched.length
  const body = element(doc, "div", "", "d-op-bulk")

  const op = option(doc, "checkbox", "OP", true)
  const ed = option(doc, "checkbox", "ED", true)
  const kinds = element(doc, "div", "", "d-op-bulk-row")
  kinds.append(op.wrapper, ed.wrapper)

  const onlyWatched = option(
    doc,
    "radio",
    `視聴済みの話だけ（${watched.length}話）`,
    watched.length > 0,
  )
  onlyWatched.input.disabled = watched.length === 0
  const all = option(doc, "radio", `全話（${work.episodes.length}話）`, watched.length === 0)
  const scope = element(doc, "div", "", "d-op-bulk-row")
  scope.append(onlyWatched.wrapper, all.wrapper)

  const warning = element(doc, "div", "", "d-op-bulk-warning")
  warning.setAttribute("role", "note")
  warning.append(
    element(
      doc,
      "p",
      viewed === null
        ? "視聴済みかどうかを確認できませんでした。選んだ話はすべて「視聴済」になります。"
        : `まだ見ていない${unwatched}話も「視聴済」になります。この印は後から消せません。`,
    ),
  )
  const agree = option(doc, "checkbox", "「視聴済」になってもよい", false)
  warning.append(agree.wrapper)

  const target = element(doc, "select")
  target.setAttribute("aria-label", "追加先のプレイリスト")
  target.append(new Option("新しいプレイリスト", ""))
  for (const playlist of state.playlists) {
    if (!isSystemPlaylist(playlist)) target.append(new Option(playlist.name, playlist.id))
  }
  const name = element(doc, "input")
  name.type = "text"
  name.maxLength = 200
  name.value = work.title.slice(0, 200)
  name.setAttribute("aria-label", "新しいプレイリストの名前")
  const destination = element(doc, "div", "", "d-op-bulk-row")
  destination.append(target, name)

  body.append(
    element(doc, "h4", "追加するもの"),
    kinds,
    element(doc, "h4", "対象の話"),
    scope,
    warning,
    element(doc, "h4", "追加先"),
    destination,
    element(doc, "p", "取得すると、この作品が視聴履歴の先頭に来ます。", "d-op-bulk-note"),
  )

  const value = await deps.modal.show({
    title: "OP/EDをまとめて追加",
    body: "",
    bodyNode: body,
    buttons: [
      { label: "キャンセル", value: "cancel" },
      { label: "追加する", value: "start", primary: true },
    ],
    onReady: ({ panel }) => {
      const start = panel.querySelector<HTMLButtonElement>("button[value='start']")
      const sync = (): void => {
        const needsConsent = all.input.checked && unwatched > 0
        warning.hidden = !needsConsent
        name.hidden = target.value !== ""
        if (start !== null)
          start.disabled =
            !(op.input.checked || ed.input.checked) ||
            (needsConsent && !agree.input.checked) ||
            (target.value === "" && name.value.trim() === "")
      }
      body.addEventListener("input", sync)
      body.addEventListener("change", sync)
      sync()
    },
  })
  if (value !== "start") return null
  return {
    names: new Set([...(op.input.checked ? ["OP"] : []), ...(ed.input.checked ? ["ED"] : [])]),
    episodes: all.input.checked ? work.episodes : watched,
    playlistId: target.value === "" ? null : target.value,
    newName: name.value.trim(),
  }
}

type Collected = {
  readonly items: Omit<LocalItem, "id">[]
  readonly outcome: "done" | "cancelled" | "failed"
}

async function collect(
  doc: Document,
  deps: BulkAddDeps,
  work: BulkWork,
  choice: Choice,
): Promise<Collected> {
  const items: Omit<LocalItem, "id">[] = []
  const progress = element(doc, "progress")
  progress.max = choice.episodes.length
  const label = element(doc, "p")
  label.setAttribute("aria-live", "polite")
  const body = element(doc, "div", "", "d-op-bulk")
  body.append(progress, label)
  let handle: ModalHandle | null = null
  let cancelled = false
  let finished = false
  const closed = deps.modal
    .show({
      title: "取得しています…",
      body: "",
      bodyNode: body,
      buttons: [{ label: "中止", value: "cancel" }],
      cancelOnBackdrop: false,
      onReady: (ready) => {
        handle = ready
      },
    })
    .then(() => {
      cancelled = !finished
    })

  await deps.beforeOpen(choice.episodes.map((episode) => episode.partId))
  let failures = 0
  let opened: string | null = null
  for (const [index, episode] of choice.episodes.entries()) {
    if (cancelled || failures >= MAX_FAILURES_IN_A_ROW) break
    if (index > 0) await deps.sleep(EPISODE_GAP_MS)
    if (cancelled) break
    label.textContent = `${index + 1} / ${choice.episodes.length}　${episode.number} ${episode.title}`
    const result = await deps.fetchChapters(episode.partId)
    progress.value = index + 1
    if (result === null) {
      failures += 1
      continue
    }
    failures = 0
    opened = episode.partId
    const chapters = result.chapters.map(({ start, end, type }) => ({
      startMs: start,
      endMs: end,
      type,
    }))
    for (const range of nameSkipRanges(chapters, result.durationMs)) {
      if (!choice.names.has(range.name)) continue
      items.push({
        partId: episode.partId,
        title: work.title,
        ...(episode.number === "" ? {} : { episodeNumber: episode.number }),
        episodeTitle: episode.title,
        url: `${deps.origin()}${PLAYBACK_URL_PATH}?partId=${encodeURIComponent(episode.partId)}`,
        range: { start: range.startMs, end: range.endMs, name: range.name },
      })
    }
  }
  if (opened !== null) void deps.afterOpen(opened)
  finished = true
  const failed = failures >= MAX_FAILURES_IN_A_ROW
  if (!cancelled) (handle as ModalHandle | null)?.close(null)
  await closed
  return { items, outcome: failed ? "failed" : cancelled ? "cancelled" : "done" }
}

function save(
  deps: BulkAddDeps,
  choice: Choice,
  items: readonly Omit<LocalItem, "id">[],
): Promise<CommandReply> {
  const newPlaylistId = deps.newId()
  const ids = items.map(() => deps.newId())
  return runMutation(
    deps,
    (fresh) => {
      let playlists = fresh.playlists as Parameters<typeof addItem>[0]
      let playlistId = choice.playlistId
      if (playlistId === null) {
        const created = createPlaylist(playlists, choice.newName, () => newPlaylistId)
        if (created.kind !== "updated") return null
        playlists = created.playlists
        playlistId = newPlaylistId
      }
      for (const [index, item] of items.entries()) {
        const added = addItem(playlists, { playlistId, item, nextId: () => ids[index] ?? "" })
        if (added.kind !== "updated") return null
        playlists = added.playlists
      }
      return { kind: "replace-library", playlists: [...playlists] }
    },
    deps.newId,
  )
}

export async function runBulkAdd(doc: Document, deps: BulkAddDeps): Promise<void> {
  const work = readBulkWork(doc)
  const tell = (title: string, body: string): Promise<unknown> =>
    deps.modal.show({ title, body, buttons: [{ label: "OK", value: "ok", primary: true }] })
  if (work.episodes.length === 0) return
  const viewed = await deps.fetchViewed(work.episodes.map((episode) => episode.partId))
  const choice = await choose(doc, deps, work, viewed)
  if (choice === null) return
  const { items, outcome } = await collect(doc, deps, work, choice)
  const reason =
    outcome === "failed"
      ? "途中で取得できなくなりました。ログイン状態を確認してください。\n"
      : outcome === "cancelled"
        ? "途中で中止しました。\n"
        : ""
  if (items.length === 0) {
    await tell("追加するものがありません", `${reason}選んだ話からOP/EDが見つかりませんでした。`)
    return
  }
  const reply = await save(deps, choice, items)
  if (reply.kind !== "committed") await tell("エラー", "プレイリストに保存できませんでした。")
  else await tell("追加しました", `${reason}${items.length}件をプレイリストに追加しました。`)
}
