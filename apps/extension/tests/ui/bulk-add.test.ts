// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import type { LocalCommand } from "../../../../packages/shared/src/local-model"
import { createModalHost } from "../../src/player/modal"
import type { PublicLocalState } from "../../src/storage/repository"
import { type BulkAddDeps, readBulkWork, runBulkAdd } from "../../src/ui/bulk-add"

const row = (n: number) => `
  <div class="itemModule list"><a href="cd_pc?partId=2646100${n}">
    <span class="number">＃${n}</span><h3>話${n}</h3></a></div>`

const CHAPTERS = {
  durationMs: 1_447_000,
  chapters: [
    { start: 0, end: 66_000, type: "avant" },
    { start: 66_000, end: 155_000, type: "none" },
    { start: 155_000, end: 1_352_000, type: "mainStory" },
    { start: 1_352_000, end: 1_447_000, type: "none" },
  ],
}

function setup(viewed: ReadonlySet<string> | null, over: Partial<BulkAddDeps> = {}) {
  const fetched: string[] = []
  const prepared: string[][] = []
  let saved: LocalCommand | undefined
  let id = 0
  let state: PublicLocalState = {
    schemaVersion: 2,
    revision: 3,
    playlists: [{ id: "mine", name: "既存", items: [] }],
    preferences: { windowMode: "window", collapsedPlaylists: {} },
  }
  const deps: BulkAddDeps = {
    modal: createModalHost(document),
    origin: () => "https://animestore.docomo.ne.jp",
    readPublic: async () => state,
    dispatch: async (command) => {
      saved = command
      if (command.kind === "replace-library") state = { ...state, playlists: command.playlists }
      return { kind: "committed", operationId: command.operationId, revision: 4 }
    },
    fetchChapters: async (partId) => {
      fetched.push(partId)
      return CHAPTERS
    },
    fetchViewed: async () => viewed,
    beforeOpen: async (partIds) => void prepared.push([...partIds]),
    afterOpen: async () => undefined,
    sleep: async () => undefined,
    newId: () => `id-${++id}`,
    ...over,
  }
  return { deps, fetched, prepared, saved: () => saved }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const button = (value: string) =>
  document.querySelector<HTMLButtonElement>(`.d-op-modal-footer button[value='${value}']`)
const input = (label: string) =>
  [...document.querySelectorAll("label")]
    .find((node) => node.textContent?.includes(label))
    ?.querySelector("input")
const title = () => document.querySelector(".d-op-modal-panel h3")?.textContent

describe("bulk add", () => {
  beforeEach(() => {
    document.body.innerHTML = `<h1>テスト作品（全3話）</h1><div class="itemWrapper">${row(1)}${row(2)}${row(3)}${row(1)}</div>`
  })

  it("reads the work and its episodes once each", () => {
    expect(readBulkWork(document)).toEqual({
      title: "テスト作品",
      episodes: [1, 2, 3].map((n) => ({
        partId: `2646100${n}`,
        number: `＃${n}`,
        title: `話${n}`,
      })),
    })
  })

  it("defaults to watched episodes only and saves their OP and ED", async () => {
    const { deps, fetched, saved } = setup(new Set(["26461001", "26461003"]))
    const run = runBulkAdd(document, deps)
    await settle()
    expect(input("視聴済みの話だけ")?.checked).toBe(true)
    expect(document.querySelector<HTMLElement>(".d-op-bulk-warning")?.hidden).toBe(true)
    button("start")?.click()
    await settle()
    expect(fetched).toEqual(["26461001", "26461003"])
    expect(title()).toBe("追加しました")
    button("ok")?.click()
    await run
    const command = saved()
    if (command?.kind !== "replace-library") throw new Error("not saved")
    expect(command.playlists.map((playlist) => playlist.name)).toEqual(["既存", "テスト作品"])
    expect(command.playlists[1]?.items.map((item) => [item.partId, item.range])).toEqual([
      ["26461001", { start: 66_000, end: 155_000, name: "OP" }],
      ["26461001", { start: 1_352_000, end: 1_447_000, name: "ED" }],
      ["26461003", { start: 66_000, end: 155_000, name: "OP" }],
      ["26461003", { start: 1_352_000, end: 1_447_000, name: "ED" }],
    ])
  })

  describe("ranges that are neither OP nor ED", () => {
    // Episode 1 has a cold-open part and no OP; episode 3 is the usual shape.
    const fetchChapters: BulkAddDeps["fetchChapters"] = async (partId) =>
      partId === "26461001"
        ? {
            durationMs: 1_447_000,
            chapters: [
              { start: 0, end: 200_000, type: "mainStory" },
              { start: 200_000, end: 240_000, type: "none" },
              { start: 240_000, end: 1_352_000, type: "mainStory" },
              { start: 1_352_000, end: 1_447_000, type: "none" },
            ],
          }
        : CHAPTERS
    const watched = new Set(["26461001", "26461003"])
    const names = (command: LocalCommand | undefined) => {
      if (command?.kind !== "replace-library") throw new Error("not saved")
      return command.playlists[1]?.items.map((item) => `${item.partId.at(-1)}:${item.range?.name}`)
    }

    it("are reported and can be added in episode order without fetching again", async () => {
      let calls = 0
      const { deps, saved } = setup(watched, {
        fetchChapters: (partId) => {
          calls += 1
          return fetchChapters(partId)
        },
      })
      const run = runBulkAdd(document, deps)
      await settle()
      button("start")?.click()
      await settle()
      expect(names(saved())).toEqual(["1:ED", "3:OP", "3:ED"])
      const body = document.querySelector(".d-op-modal-body")?.textContent
      expect(body).toContain("OPが見つからなかった話：＃1")
      expect(body).toContain("＃1　パート1（3:20〜4:00）")
      expect(button("extra")?.disabled).toBe(true)
      input("パート1")?.click()
      expect(button("extra")?.disabled).toBe(false)
      button("extra")?.click()
      await settle()
      expect(names(saved())).toEqual(["1:パート1", "1:ED", "3:OP", "3:ED"])
      expect(calls).toBe(2)
      button("ok")?.click()
      await run
    })

    it("are added straight away when asked for", async () => {
      const { deps, saved } = setup(watched, { fetchChapters })
      const run = runBulkAdd(document, deps)
      await settle()
      input("その他の区間")?.click()
      button("start")?.click()
      await settle()
      expect(names(saved())).toEqual(["1:パート1", "1:ED", "3:OP", "3:ED"])
      expect(button("extra")).toBeNull()
      button("ok")?.click()
      await run
    })

    it("are left out when the result is simply closed", async () => {
      const { deps, saved } = setup(watched, { fetchChapters })
      const run = runBulkAdd(document, deps)
      await settle()
      button("start")?.click()
      await settle()
      button("ok")?.click()
      await run
      expect(names(saved())).toEqual(["1:ED", "3:OP", "3:ED"])
    })
  })

  it("names the episodes that gave no answer", async () => {
    const { deps } = setup(new Set(["26461001", "26461003"]), {
      fetchChapters: async (partId) => (partId === "26461001" ? null : CHAPTERS),
    })
    const run = runBulkAdd(document, deps)
    await settle()
    button("start")?.click()
    await settle()
    expect(document.querySelector(".d-op-modal-body")?.textContent).toContain(
      "取得できなかった話：＃1",
    )
    button("ok")?.click()
    await run
  })

  it("needs an explicit yes before marking unwatched episodes", async () => {
    const { deps, fetched, prepared } = setup(new Set(["26461001"]))
    const run = runBulkAdd(document, deps)
    await settle()
    input("全話")?.click()
    expect(document.querySelector<HTMLElement>(".d-op-bulk-warning")?.hidden).toBe(false)
    expect(document.querySelector(".d-op-bulk-warning")?.textContent).toContain("まだ見ていない2話")
    expect(button("start")?.disabled).toBe(true)
    expect(fetched).toEqual([])
    input("「視聴済」になってもよい")?.click()
    expect(button("start")?.disabled).toBe(false)
    button("start")?.click()
    await settle()
    expect(fetched).toHaveLength(3)
    expect(prepared).toEqual([["26461001", "26461002", "26461003"]])
    button("ok")?.click()
    await run
  })

  it("treats every episode as unwatched when that cannot be checked", async () => {
    const { deps } = setup(null)
    const run = runBulkAdd(document, deps)
    await settle()
    expect(input("視聴済みの話だけ")?.disabled).toBe(true)
    expect(button("start")?.disabled).toBe(true)
    button("cancel")?.click()
    await run
  })

  it("stops asking when the API stops answering, and on cancel keeps what it has", async () => {
    const failing = setup(new Set(["26461001", "26461002", "26461003"]), {
      fetchChapters: async () => null,
    })
    let run = runBulkAdd(document, failing.deps)
    await settle()
    button("start")?.click()
    await settle()
    expect(title()).toBe("追加するものがありません")
    button("ok")?.click()
    await run
    expect(failing.saved()).toBeUndefined()

    let release: () => void = () => undefined
    const slow = setup(new Set(["26461001", "26461002", "26461003"]), {
      sleep: () => new Promise((resolve) => (release = resolve)),
    })
    run = runBulkAdd(document, slow.deps)
    await settle()
    button("start")?.click()
    await settle()
    button("cancel")?.click()
    release()
    await settle()
    expect(slow.fetched).toEqual(["26461001"])
    expect(document.querySelector(".d-op-modal-body")?.textContent).toContain("途中で中止しました")
    button("ok")?.click()
    await run
    expect(slow.saved()).toBeDefined()
  })
})
