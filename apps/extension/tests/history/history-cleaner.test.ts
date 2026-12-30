// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { createHistoryCleaner } from "../../src/history/history-cleaner"
import { createHistoryRecord, workOfPart } from "../../src/history/history-record"

type Setup = {
  readonly enabled?: boolean
  readonly viewed?: readonly string[]
  readonly viewedCode?: string
  readonly listed?: readonly string[]
  readonly hideAction?: string
  readonly stored?: Record<string, unknown>
}

function setup(options: Setup = {}) {
  const viewed = new Set(options.viewed ?? [])
  const posts: { readonly url: string; readonly body: Record<string, string> }[] = []
  const calls: string[] = []
  const store: Record<string, unknown> = { ...options.stored }
  const historyHtml = `
    <form name="pageForm"><input name="selectPage" value="1"></form>
    <form name="hideRecordForm" method="post">
      <input name="editModeFlag" value="1"><input name="hideTarget" value="">
      <input name="selectPage" value="1"><input name="_csrf" value="token">
    </form>
    <input id="hideAction" value="${options.hideAction ?? "mp_viw?fR020004S003_hideRecord"}">
    ${(options.listed ?? []).map((id) => `<div class="itemModule"><input name="workId" value="${id}"></div>`).join("")}`
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    if (init?.method === "POST") {
      posts.push({ url, body: Object.fromEntries(init.body as URLSearchParams) })
      return new Response("")
    }
    if (url.includes("WS100107")) {
      const ids = url.split("workPartIdList=")[1]?.split("_") ?? []
      return Response.json({
        resultCd: options.viewedCode ?? "00",
        data: {
          workPartList: ids.map((id) => ({ workPartId: id, viewed: viewed.has(id) ? "1" : "0" })),
        },
      })
    }
    return new Response(historyHtml)
  }) as typeof fetch
  const make = () =>
    createHistoryCleaner({
      enabled: async () => options.enabled !== false,
      record: createHistoryRecord({
        get: async (key) => ({ [key]: store[key] }),
        set: async (values) => void Object.assign(store, values),
      }),
      fetchImpl,
      parseHtml: (html) => new DOMParser().parseFromString(html, "text/html"),
      sleep: async () => undefined,
    })
  return { make, cleaner: make(), posts, calls, viewed }
}

const PART = "26461002"

describe("history cleaner", () => {
  it("removes exactly the one work that only d-OP opened", async () => {
    const { cleaner, posts } = setup({ listed: ["11111", "26461", "22222"] })
    await cleaner.prepare([PART])
    expect(await cleaner.clean(PART)).toBe("cleaned")
    expect(posts).toEqual([
      {
        url: "/animestore/mp_viw?fR020004S003_hideRecord",
        body: { editModeFlag: "1", hideTarget: "26461", selectPage: "1", _csrf: "token" },
      },
    ])
  })

  it("never touches a work with any episode watched outside d-OP", async () => {
    const { cleaner, posts } = setup({ viewed: ["26461007"], listed: ["26461"] })
    await cleaner.prepare([PART])
    expect(await cleaner.clean(PART)).toBe("kept")
    expect(posts).toEqual([])
  })

  it("still cleans on the next visit although the mark from last time remains", async () => {
    const { cleaner, make, posts, viewed } = setup({ listed: ["26461"] })
    await cleaner.prepare([PART])
    viewed.add(PART) // the server marks it as watched, permanently
    const nextVisit = make()
    await nextVisit.prepare(["26461005"])
    expect(await nextVisit.clean("26461005")).toBe("cleaned")
    expect(posts).toHaveLength(1)
  })

  it("stops for good once the user really watches the work", async () => {
    const { cleaner, make, posts, viewed } = setup({ listed: ["26461"] })
    await cleaner.prepare([PART])
    viewed.add(PART)
    await cleaner.keep(PART)
    expect(await cleaner.clean(PART)).toBe("kept")
    const nextVisit = make()
    await nextVisit.prepare([PART])
    expect(await nextVisit.clean(PART)).toBe("kept")
    expect(posts).toEqual([])
  })

  it.each([
    ["switched off", { enabled: false }],
    ["the watched check fails", { viewedCode: "86" }],
    ["the removal form changed", { hideAction: "mp_fav?somethingElse" }],
  ] as const)("does nothing when %s", async (_label, options) => {
    const { cleaner, posts } = setup({ ...options, listed: ["26461"] })
    await cleaner.prepare([PART])
    expect(await cleaner.clean(PART)).not.toBe("cleaned")
    expect(posts).toEqual([])
  })

  it("does nothing without a check beforehand, and makes no request while off", async () => {
    const unprepared = setup({ listed: ["26461"] })
    expect(await unprepared.cleaner.clean(PART)).toBe("kept")
    const off = setup({ enabled: false })
    await off.cleaner.prepare([PART])
    expect(off.calls).toEqual([])
  })

  it("only understands regular episode ids", () => {
    expect(workOfPart("26461002")).toBe("26461")
    expect(workOfPart("C0000123")).toBeNull()
    expect(workOfPart("123456789")).toBeNull()
  })
})
