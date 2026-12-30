// Opt-in (preferences.cleanHistory): take a work back out of the viewing
// history when d-OP is the only reason it is there.
//
// Opening an episode records it server-side and nothing can prevent that, so
// the only remedy is d-Anime's own "remove from history" form, which works per
// WORK. A work is therefore touched only when none of its episodes had been
// watched other than through d-OP; anything uncertain is left alone. The
// per-episode "視聴済" mark cannot be removed (verified live 2026-12-30).
import { type HistoryRecord, partOfWork, workOfPart } from "./history-record"
import { fetchViewedParts } from "./viewed-parts"

const HISTORY_PATH = "/animestore/mp_viw_pc"
const HIDE_ACTION = /^mp_viw\?\w+hideRecord$/
const EPISODES_CHECKED = 200
/** Let the server finish recording the episode before removing it. */
const SETTLE_MS = 4000

export type HistoryCleaner = {
  /** Call BEFORE an episode is opened — afterwards it always looks watched. */
  readonly prepare: (partIds: readonly string[]) => Promise<void>
  /** Call once the episode has been opened. */
  readonly clean: (partId: string) => Promise<"cleaned" | "kept" | "failed">
  /** The user is really watching this work: never touch it again. */
  readonly keep: (partId: string) => Promise<void>
}

export function createHistoryCleaner(deps: {
  readonly enabled: () => Promise<boolean>
  readonly record: HistoryRecord
  readonly fetchImpl: typeof fetch
  readonly parseHtml: (html: string) => Document
  readonly sleep: (ms: number) => Promise<void>
  readonly log?: (label: string, data?: unknown) => void
}): HistoryCleaner {
  const mayClean = new Map<string, boolean>()

  const viewedEpisodes = (workId: string): Promise<ReadonlySet<string> | null> =>
    fetchViewedParts(
      Array.from({ length: EPISODES_CHECKED }, (_, i) => partOfWork(workId, i + 1)),
      deps.fetchImpl,
    )

  return {
    prepare: async (partIds) => {
      try {
        if (!(await deps.enabled())) return
        const works = new Map<string, string[]>()
        for (const partId of partIds) {
          const workId = workOfPart(partId)
          if (workId !== null) works.set(workId, [...(works.get(workId) ?? []), partId])
        }
        for (const [workId, parts] of works) {
          if (mayClean.get(workId) !== false) {
            const [viewed, opened] = await Promise.all([
              viewedEpisodes(workId),
              deps.record.openedBy(workId),
            ])
            const only =
              viewed !== null && opened !== null && [...viewed].every((id) => opened.has(id))
            mayClean.set(workId, only)
          }
          if (mayClean.get(workId) === true) await deps.record.add(workId, parts)
        }
      } catch (error) {
        deps.log?.("history-prepare-failed", error)
      }
    },

    clean: async (partId) => {
      const workId = workOfPart(partId)
      if (workId === null || mayClean.get(workId) !== true) return "kept"
      try {
        await deps.sleep(SETTLE_MS)
        if (mayClean.get(workId) !== true) return "kept"
        const page = await deps.fetchImpl(HISTORY_PATH, {
          credentials: "same-origin",
          cache: "no-store",
        })
        const doc = deps.parseHtml(await page.text())
        const listed = [
          ...doc.querySelectorAll<HTMLInputElement>(".itemModule input[name='workId']"),
        ].some((input) => input.value === workId)
        if (!listed) return "cleaned"
        const form = doc.querySelector<HTMLFormElement>("form[name='hideRecordForm']")
        const action = doc.querySelector<HTMLInputElement>("#hideAction")?.value ?? ""
        if (form === null || !HIDE_ACTION.test(action)) return "failed"
        const body = new URLSearchParams()
        for (const input of form.querySelectorAll("input")) body.set(input.name, input.value)
        if (!body.has("hideTarget") || !body.has("_csrf")) return "failed"
        body.set("hideTarget", workId) // exactly this one work
        const reply = await deps.fetchImpl(`/animestore/${action}`, {
          method: "POST",
          credentials: "same-origin",
          body,
        })
        return reply.ok ? "cleaned" : "failed"
      } catch (error) {
        deps.log?.("history-clean-failed", error)
        return "failed"
      }
    },

    keep: async (partId) => {
      const workId = workOfPart(partId)
      if (workId === null || mayClean.get(workId) === false) return
      mayClean.set(workId, false)
      try {
        // Works d-OP never opened need no note: they are never cleaned anyway.
        if ((await deps.record.openedBy(workId))?.size) await deps.record.keep(workId)
      } catch (error) {
        deps.log?.("history-keep-failed", error)
      }
    },
  }
}
