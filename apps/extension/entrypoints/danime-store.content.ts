import { browser } from "wxt/browser"
import { defineContentScript } from "wxt/utils/define-content-script"
import "../src/ui/store.css"
import "../src/player/modal.css"
import type { LocalCommand } from "../../../packages/shared/src/local-model"
import { partInfoUrl } from "../../../packages/shared/src/origins"
import { createHistoryCleaner } from "../src/history/history-cleaner"
import { createHistoryRecord } from "../src/history/history-record"
import { fetchViewedParts } from "../src/history/viewed-parts"
import { STORE_DEBOUNCE_MS } from "../src/player/constants"
import { createModalHost } from "../src/player/modal"
import type { CommandReply, PublicLocalState } from "../src/storage/repository"
import { runBulkAdd } from "../src/ui/bulk-add"
import { createStorePage, fetchPartChapters } from "../src/ui/store-page"

export default defineContentScript({
  matches: [
    "https://animestore.docomo.ne.jp/animestore/*",
    "https://anime.dmkt-sp.jp/animestore/*",
  ],
  excludeMatches: [
    "https://animestore.docomo.ne.jp/animestore/sc_d_pc*",
    "https://anime.dmkt-sp.jp/animestore/sc_d_pc*",
  ],
  runAt: "document_idle",
  main() {
    // Belt + suspenders: the data attribute survives SPA soft-reloads where
    // the module itself may re-evaluate (legacy __dOpStoreInitialized flag).
    if (document.documentElement.hasAttribute("data-dop-store-init")) return
    document.documentElement.setAttribute("data-dop-store-init", "1")

    // This script runs on every d-Anime page, so it stays free of the schema
    // library: replies come from our own background, which validates commands.
    const readPublic = (): Promise<PublicLocalState> =>
      browser.runtime.sendMessage({ type: "DOP_STORAGE_READ_PUBLIC" })
    const dispatch = (command: LocalCommand): Promise<CommandReply> =>
      browser.runtime.sendMessage({ type: "DOP_STORAGE_COMMAND", command })
    const sleep = (ms: number): Promise<void> =>
      new Promise((resolve) => window.setTimeout(resolve, ms))
    const fetchPage: typeof fetch = (input, init) => window.fetch(input, init)
    const log = (label: string, data?: unknown): void =>
      console.warn("[d-op store]", label, data ?? "")

    const modal = createModalHost(document)
    const history = createHistoryCleaner({
      enabled: async () => (await readPublic()).preferences.cleanHistory === true,
      record: createHistoryRecord(browser.storage.local),
      fetchImpl: fetchPage,
      parseHtml: (html) => new DOMParser().parseFromString(html, "text/html"),
      sleep,
      log,
    })
    const opening = {
      fetchChapters: (partId: string) =>
        fetchPartChapters({ url: partInfoUrl(window.location.origin, partId) }),
      beforeOpen: history.prepare,
      afterOpen: history.clean,
      origin: () => window.location.origin,
      modal,
    }
    const page = createStorePage(document, {
      ...opening,
      bulkAdd: () =>
        runBulkAdd(document, {
          ...opening,
          readPublic,
          dispatch,
          fetchViewed: (partIds) =>
            fetchViewedParts(partIds, fetchPage).catch((error: unknown) => {
              log("viewed-check-failed", error)
              return null
            }),
          sleep,
          newId: () => crypto.randomUUID(),
        }),
      requestPlayer: (url) => browser.runtime.sendMessage({ kind: "REQUEST_PLAYER", url }),
      schedule: (callback, ms) => window.setTimeout(callback, ms),
      cancelTimer: (timer) => window.clearTimeout(timer as number),
      debounceMs: STORE_DEBOUNCE_MS,
      log,
    })
    page.start()
    window.addEventListener("pagehide", () => page.dispose(), { once: true })
  },
})
