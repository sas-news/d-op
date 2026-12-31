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
import { formatSec, isSystemPlaylist } from "./format"
import { runMutation } from "./run-mutation"
import type { ChapterFetchResult } from "./store-page"

/** Pause between episodes; this is a favour to d-Anime, not a race. */
const EPISODE_GAP_MS = 700
/** Give up when the API stops answering (logged out, changed, blocked). */
const MAX_FAILURES_IN_A_ROW = 3
/** Episode names spelled out in the result before "ほかN話". */
const MAX_LISTED_EPISODES = 10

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

type Kind = "OP" | "ED"
const KINDS: readonly Kind[] = ["OP", "ED"]
const isKind = (name: string): name is Kind => name === "OP" || name === "ED"

type Choice = {
  readonly names: ReadonlySet<Kind>
  /** Also take ranges that are neither OP nor ED (intros, パートN). */
  readonly others: boolean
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
  const others = option(doc, "checkbox", "その他の区間", false)
  kinds.append(op.wrapper, ed.wrapper, others.wrapper)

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
    element(
      doc,
      "p",
      "「その他」は、イントロやOP/EDと判別できなかった区間です。",
      "d-op-bulk-note",
    ),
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
            !(op.input.checked || ed.input.checked || others.input.checked) ||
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
    names: new Set(KINDS.filter((kind) => (kind === "OP" ? op : ed).input.checked)),
    others: others.input.checked,
    episodes: all.input.checked ? work.episodes : watched,
    playlistId: target.value === "" ? null : target.value,
    newName: name.value.trim(),
  }
}

/** One range found while collecting, in episode order. */
type Entry = {
  readonly id: string
  readonly episode: string
  readonly item: Omit<LocalItem, "id">
  /** False: neither OP nor ED, and not asked for — offered afterwards. */
  readonly wanted: boolean
}
type Collected = {
  readonly entries: readonly Entry[]
  /** Episodes without a requested OP/ED, and ones that gave no answer. */
  readonly missing: ReadonlyMap<Kind, readonly string[]>
  readonly unread: readonly string[]
  readonly outcome: "done" | "cancelled" | "failed"
}

async function collect(
  doc: Document,
  deps: BulkAddDeps,
  work: BulkWork,
  choice: Choice,
): Promise<Collected> {
  const entries: Entry[] = []
  const missing = new Map<Kind, string[]>([...choice.names].map((kind) => [kind, []]))
  const unread: string[] = []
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
    const name = episode.number === "" ? episode.title : episode.number
    if (result === null) {
      failures += 1
      unread.push(name)
      continue
    }
    failures = 0
    opened = episode.partId
    const chapters = result.chapters.map(({ start, end, type }) => ({
      startMs: start,
      endMs: end,
      type,
    }))
    const ranges = nameSkipRanges(chapters, result.durationMs)
    for (const [kind, episodes] of missing) {
      if (!ranges.some((range) => range.name === kind)) episodes.push(name)
    }
    for (const range of ranges) {
      const known = isKind(range.name)
      if (isKind(range.name) && !choice.names.has(range.name)) continue
      entries.push({
        id: deps.newId(),
        episode: name,
        wanted: known || choice.others,
        item: {
          partId: episode.partId,
          title: work.title,
          ...(episode.number === "" ? {} : { episodeNumber: episode.number }),
          episodeTitle: episode.title,
          url: `${deps.origin()}${PLAYBACK_URL_PATH}?partId=${encodeURIComponent(episode.partId)}`,
          range: { start: range.startMs, end: range.endMs, name: range.name },
        },
      })
    }
  }
  if (opened !== null) void deps.afterOpen(opened)
  finished = true
  const failed = failures >= MAX_FAILURES_IN_A_ROW
  if (!cancelled) (handle as ModalHandle | null)?.close(null)
  await closed
  return {
    entries,
    missing,
    unread,
    outcome: failed ? "failed" : cancelled ? "cancelled" : "done",
  }
}

type Target = {
  readonly id: string
  /** Name to create the playlist with, or null when it already exists. */
  readonly create: string | null
}

/** Put the `added` ids next to their neighbours in `order`, not at the end. */
function inOrder(
  items: readonly LocalItem[],
  order: ReadonlyMap<string, number>,
  added: ReadonlySet<string>,
): LocalItem[] {
  const placed = items.filter((item) => !added.has(item.id))
  const rank = (item: LocalItem): number => order.get(item.id) ?? Number.NaN
  for (const item of items.filter((candidate) => added.has(candidate.id))) {
    const before = placed.findLastIndex((other) => rank(other) < rank(item))
    const after = placed.findIndex((other) => rank(other) > rank(item))
    placed.splice(before !== -1 ? before + 1 : after !== -1 ? after : placed.length, 0, item)
  }
  return placed
}

function save(
  deps: BulkAddDeps,
  target: Target,
  entries: readonly Entry[],
  order: ReadonlyMap<string, number>,
): Promise<CommandReply> {
  const added = new Set(entries.map((entry) => entry.id))
  return runMutation(
    deps,
    (fresh) => {
      let playlists = fresh.playlists as Parameters<typeof addItem>[0]
      if (target.create !== null) {
        const created = createPlaylist(playlists, target.create, () => target.id)
        if (created.kind !== "updated") return null
        playlists = created.playlists
      }
      for (const { id, item } of entries) {
        const result = addItem(playlists, { playlistId: target.id, item, nextId: () => id })
        if (result.kind !== "updated") return null
        playlists = result.playlists
      }
      return {
        kind: "replace-library",
        playlists: playlists.map((playlist) =>
          playlist.id === target.id
            ? { ...playlist, items: inOrder(playlist.items, order, added) }
            : playlist,
        ),
      }
    },
    deps.newId,
  )
}

function listEpisodes(names: readonly string[]): string {
  const rest = names.length - MAX_LISTED_EPISODES
  return `${names.slice(0, MAX_LISTED_EPISODES).join("、")}${rest > 0 ? ` ほか${rest}話` : ""}`
}

/** Report what happened; returns the leftover ranges the user wants as well. */
async function report(
  doc: Document,
  deps: BulkAddDeps,
  title: string,
  lines: readonly string[],
  leftovers: readonly Entry[],
): Promise<readonly Entry[]> {
  const body = element(doc, "div", "", "d-op-bulk")
  for (const line of lines) body.append(element(doc, "p", line))
  if (leftovers.length === 0) {
    await deps.modal.show({
      title,
      body: "",
      bodyNode: body,
      buttons: [{ label: "OK", value: "ok", primary: true }],
    })
    return []
  }

  const rows = leftovers.map((entry) => {
    const range = entry.item.range
    const time = range === null ? "" : `（${formatSec(range.start)}〜${formatSec(range.end)}）`
    const label = `${entry.episode}　${range?.name ?? ""}${time}`
    return { entry, ...option(doc, "checkbox", label, false) }
  })
  const list = element(doc, "div", "", "d-op-bulk-list")
  list.append(...rows.map((row) => row.wrapper))
  const all = option(doc, "checkbox", "すべて選ぶ", false)
  all.wrapper.hidden = rows.length < 2
  body.append(
    element(doc, "h4", "OP/EDと判別できなかった区間"),
    element(doc, "p", "必要なものを選ぶと、続けて追加できます。"),
    all.wrapper,
    list,
  )
  const value = await deps.modal.show({
    title,
    body: "",
    bodyNode: body,
    // Closing by accident would lose ranges that cost a "watched" mark.
    cancelOnBackdrop: false,
    buttons: [
      { label: "閉じる", value: "ok" },
      { label: "選んだ区間を追加", value: "extra", primary: true, disabled: true },
    ],
    onReady: ({ panel }) => {
      const add = panel.querySelector<HTMLButtonElement>("button[value='extra']")
      const sync = (): void => {
        const checked = rows.filter((row) => row.input.checked).length
        all.input.checked = checked === rows.length
        all.input.indeterminate = checked > 0 && checked < rows.length
        if (add !== null) add.disabled = checked === 0
      }
      all.input.addEventListener("change", () => {
        for (const row of rows) row.input.checked = all.input.checked
        sync()
      })
      list.addEventListener("change", sync)
      // The primary button starts disabled and cannot take the initial focus.
      ;(rows.length < 2 ? rows[0] : all)?.input.focus()
    },
  })
  return value === "extra" ? rows.filter((row) => row.input.checked).map((row) => row.entry) : []
}

export async function runBulkAdd(doc: Document, deps: BulkAddDeps): Promise<void> {
  const work = readBulkWork(doc)
  if (work.episodes.length === 0) return
  const viewed = await deps.fetchViewed(work.episodes.map((episode) => episode.partId))
  const choice = await choose(doc, deps, work, viewed)
  if (choice === null) return
  const { entries, missing, unread, outcome } = await collect(doc, deps, work, choice)
  const order = new Map(entries.map((entry, index) => [entry.id, index]))
  const wanted = entries.filter((entry) => entry.wanted)
  const leftovers = entries.filter((entry) => !entry.wanted)
  let target: Target =
    choice.playlistId === null
      ? { id: deps.newId(), create: choice.newName }
      : { id: choice.playlistId, create: null }
  const add = async (chosen: readonly Entry[]): Promise<boolean> => {
    const reply = await save(deps, target, chosen, order)
    if (reply.kind !== "committed") {
      await report(doc, deps, "エラー", ["プレイリストに保存できませんでした。"], [])
      return false
    }
    target = { id: target.id, create: null }
    return true
  }

  const lines: string[] = []
  if (outcome === "failed")
    lines.push("途中で取得できなくなりました。ログイン状態を確認してください。")
  if (outcome === "cancelled") lines.push("途中で中止しました。")
  if (wanted.length > 0) {
    if (!(await add(wanted))) return
    lines.push(`${wanted.length}件をプレイリストに追加しました。`)
  } else lines.push("選んだ話から、指定した区間は見つかりませんでした。")
  for (const [kind, episodes] of missing) {
    if (episodes.length > 0) lines.push(`${kind}が見つからなかった話：${listEpisodes(episodes)}`)
  }
  if (unread.length > 0) lines.push(`取得できなかった話：${listEpisodes(unread)}`)

  const title = wanted.length > 0 ? "追加しました" : "追加するものがありません"
  const extra = await report(doc, deps, title, lines, leftovers)
  if (extra.length > 0 && (await add(extra)))
    await report(doc, deps, "追加しました", [`${extra.length}件を追加しました。`], [])
}
