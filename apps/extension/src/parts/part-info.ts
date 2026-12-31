// Episode cards for playlists: thumbnail and availability from d-Anime's public
// part-info endpoint. Unlike the player API this one needs no login and leaves
// no viewing history. On unless switched off (preferences.thumbnails): it is the
// only ordinary feature that talks to a server from the extension's own pages.
import type { LocalPreferences } from "../../../../packages/shared/src/local-model"
import type { StorageDriver } from "../storage/driver"

/** Absent means on; only an explicit "off" stops the requests. */
export function thumbnailsEnabled(preferences: LocalPreferences): boolean {
  return preferences.thumbnails !== false
}

export type PartInfo = {
  /** https image on d-Anime's CDN; null when the episode has none. */
  readonly thumbnail: string | null
  /** False once the episode is no longer in the catalogue. */
  readonly available: boolean
  /** End of availability, epoch ms; null when open-ended. */
  readonly endsAt: number | null
}
type CachedPart = PartInfo & { readonly fetchedAt: number }

export const PART_INFO_KEY = "dop_part_info"
export const PART_INFO_MAX_IDS = 200
const PART_URL = "https://animestore.docomo.ne.jp/animestore/rest/WS030101?partId="
const THUMB_HOST = /^https:\/\/cs\d+\.animestore\.docomo\.ne\.jp\//
const FRESH_MS = 7 * 86_400_000
const MAX_CACHED = 3000
const PARALLEL = 4

/** "2026/12/31 23:59" is Japan time. */
function parseJst(value: unknown): number | null {
  const match =
    typeof value === "string" ? /^(\d{4})\/(\d{2})\/(\d{2})(?: (\d{2}):(\d{2}))?/.exec(value) : null
  if (match === null) return null
  const [, year, month, day, hour = "00", minute = "00"] = match
  const time = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00+09:00`)
  return Number.isNaN(time) ? null : time
}

export function parsePartInfo(body: unknown): PartInfo | null {
  if (typeof body !== "object" || body === null) return null
  const record = body as Record<string, unknown>
  if (typeof record["resultCd"] !== "string") return null
  // Unknown or withdrawn episodes answer with every field null.
  if (record["partId"] === null || record["partId"] === undefined)
    return { thumbnail: null, available: false, endsAt: null }
  const scene = record["mainScenePath"]
  return {
    thumbnail: typeof scene === "string" && THUMB_HOST.test(scene) ? scene : null,
    available: true,
    endsAt: parseJst(record["publicEndDate"]),
  }
}

export type PartInfoService = {
  readonly get: (partIds: readonly string[]) => Promise<Record<string, PartInfo>>
}

export function createPartInfoService(deps: {
  readonly driver: StorageDriver
  readonly fetchImpl: typeof fetch
  readonly now: () => number
}): PartInfoService {
  let cache: Map<string, CachedPart> | null = null
  const inFlight = new Map<string, Promise<PartInfo | null>>()

  async function load(): Promise<Map<string, CachedPart>> {
    if (cache !== null) return cache
    const stored = (await deps.driver.get([PART_INFO_KEY]))[PART_INFO_KEY]
    cache ??= new Map(Object.entries((stored ?? {}) as Record<string, CachedPart>))
    return cache
  }

  async function fetchPart(partId: string): Promise<PartInfo | null> {
    try {
      const response = await deps.fetchImpl(PART_URL + encodeURIComponent(partId), {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(10_000),
      })
      return response.ok ? parsePartInfo(await response.json()) : null
    } catch {
      return null
    }
  }

  return {
    get: async (partIds) => {
      const known = await load()
      const ids = [...new Set(partIds)].slice(0, PART_INFO_MAX_IDS)
      const queue = ids.filter((id) => {
        const hit = known.get(id)
        return hit === undefined || deps.now() - hit.fetchedAt > FRESH_MS
      })
      let changed = false
      await Promise.all(
        Array.from({ length: PARALLEL }, async () => {
          for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
            const request = inFlight.get(id) ?? fetchPart(id)
            inFlight.set(id, request)
            const info = await request
            inFlight.delete(id)
            if (info === null) continue // offline or changed shape: keep the old entry
            known.delete(id) // re-insert as newest
            known.set(id, { ...info, fetchedAt: deps.now() })
            changed = true
          }
        }),
      )
      if (changed) {
        for (const id of known.keys()) {
          if (known.size <= MAX_CACHED) break
          known.delete(id)
        }
        await deps.driver.set({ [PART_INFO_KEY]: Object.fromEntries(known) })
      }
      const result: Record<string, PartInfo> = {}
      for (const id of ids) {
        const hit = known.get(id)
        if (hit === undefined) continue
        const { fetchedAt: _fetchedAt, ...info } = hit
        result[id] = info
      }
      return result
    },
  }
}
