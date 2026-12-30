// Thumbnails for playlist rows. Rows render immediately with an empty slot;
// hydrate() asks the background for the missing episodes and fills them in.
import type { PartInfo } from "../parts/part-info"

const SOON_MS = 45 * 86_400_000

export type PartThumbs = {
  readonly setEnabled: (enabled: boolean) => void
  /** A slot for one row, or null while thumbnails are switched off. */
  readonly slot: (doc: Document, partId: string) => HTMLElement | null
  /** Fetch and fill every empty slot under `root`. */
  readonly hydrate: (root: ParentNode) => Promise<void>
}

export function createPartThumbs(deps: {
  readonly request: (partIds: readonly string[]) => Promise<unknown>
  readonly now: () => number
  readonly log?: ((label: string, data?: unknown) => void) | undefined
}): PartThumbs {
  const known = new Map<string, PartInfo>()
  const asked = new Set<string>()
  let enabled = false

  function fill(slot: HTMLElement, info: PartInfo): void {
    const doc = slot.ownerDocument
    slot.replaceChildren()
    if (info.thumbnail !== null) {
      const image = doc.createElement("img")
      image.alt = "" // the row text already names the episode
      image.loading = "lazy"
      image.decoding = "async"
      image.referrerPolicy = "no-referrer"
      image.src = info.thumbnail
      slot.appendChild(image)
    }
    const label = !info.available
      ? "配信終了"
      : info.endsAt !== null && info.endsAt - deps.now() < SOON_MS
        ? `〜${new Date(info.endsAt).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", timeZone: "Asia/Tokyo" })}`
        : null
    if (label !== null) {
      const badge = doc.createElement("span")
      badge.className = "part-thumb-badge"
      badge.textContent = label
      slot.appendChild(badge)
    }
  }

  return {
    setEnabled: (next) => {
      enabled = next
    },
    slot: (doc, partId) => {
      if (!enabled) return null
      const slot = doc.createElement("span")
      slot.className = "part-thumb"
      slot.dataset["partId"] = partId
      const info = known.get(partId)
      if (info !== undefined) fill(slot, info)
      return slot
    },
    hydrate: async (root) => {
      if (!enabled) return
      const slots = [...root.querySelectorAll<HTMLElement>(".part-thumb")]
      const missing = [
        ...new Set(
          slots
            .map((slot) => slot.dataset["partId"] ?? "")
            .filter((id) => id !== "" && !known.has(id) && !asked.has(id)),
        ),
      ]
      for (let i = 0; i < missing.length; i += 40) {
        const batch = missing.slice(i, i + 40)
        for (const id of batch) asked.add(id)
        try {
          const reply = (await deps.request(batch)) as Record<string, PartInfo> | undefined
          for (const [id, info] of Object.entries(reply ?? {})) known.set(id, info)
        } catch (error) {
          deps.log?.("part-info-failed", error)
          return
        }
        for (const slot of root.querySelectorAll<HTMLElement>(".part-thumb:empty")) {
          const info = known.get(slot.dataset["partId"] ?? "")
          if (info !== undefined) fill(slot, info)
        }
      }
    },
  }
}
