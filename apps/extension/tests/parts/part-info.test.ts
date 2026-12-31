import { describe, expect, it } from "vitest"
import { createPartInfoService, parsePartInfo, thumbnailsEnabled } from "../../src/parts/part-info"
import { InMemoryStorageDriver } from "../../src/storage/driver"

const THUMB = "https://cs1.animestore.docomo.ne.jp/anime/2/64/61/x/26461002_1_2.png?1"
const part = (over: Record<string, unknown> = {}) => ({
  resultCd: "1",
  partId: "26461002",
  mainScenePath: THUMB,
  publicEndDate: "",
  ...over,
})

describe("part info", () => {
  it("reads thumbnail and end date, and recognises withdrawn episodes", () => {
    expect(parsePartInfo(part())).toEqual({ thumbnail: THUMB, available: true, endsAt: null })
    expect(parsePartInfo(part({ publicEndDate: "2027/01/31 23:59" }))?.endsAt).toBe(
      Date.parse("2027-01-31T14:59:00Z"),
    )
    expect(parsePartInfo({ resultCd: "4", partId: null })).toEqual({
      thumbnail: null,
      available: false,
      endsAt: null,
    })
    expect(parsePartInfo(part({ mainScenePath: "https://evil.example/x.png" }))?.thumbnail).toBe(
      null,
    )
    expect(parsePartInfo("<html>")).toBeNull()
  })

  it("asks once per episode, without credentials, and caches across restarts", async () => {
    const driver = new InMemoryStorageDriver()
    const requests: { readonly url: string; readonly init: RequestInit | undefined }[] = []
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init })
      return Response.json(part())
    }) as typeof fetch
    let now = 1_000
    const make = () => createPartInfoService({ driver, fetchImpl, now: () => now })
    const service = make()
    await Promise.all([service.get(["a", "a", "b"]), service.get(["a"])])
    expect(requests).toHaveLength(2)
    expect(requests[0]?.init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" })
    expect(await make().get(["a"])).toEqual({
      a: { thumbnail: THUMB, available: true, endsAt: null },
    })
    expect(requests).toHaveLength(2)
    now += 8 * 86_400_000
    await make().get(["a"])
    expect(requests).toHaveLength(3)
  })

  it("keeps what it knows when offline", async () => {
    const driver = new InMemoryStorageDriver()
    let online = true
    let now = 0
    const service = createPartInfoService({
      driver,
      now: () => now,
      fetchImpl: (async () => {
        if (!online) throw new Error("offline")
        return Response.json(part())
      }) as typeof fetch,
    })
    await service.get(["a"])
    online = false
    now = 30 * 86_400_000
    expect(await service.get(["a", "b"])).toEqual({
      a: { thumbnail: THUMB, available: true, endsAt: null },
    })
  })
})

describe("thumbnailsEnabled", () => {
  const base = { windowMode: "window", collapsedPlaylists: {} } as const
  it("is on by default and respects an explicit off", () => {
    expect(thumbnailsEnabled(base)).toBe(true)
    expect(thumbnailsEnabled({ ...base, thumbnails: true })).toBe(true)
    expect(thumbnailsEnabled({ ...base, thumbnails: false })).toBe(false)
  })
})
