// Which works d-OP itself put into the viewing history, kept on this device.
// "keep" marks a work the user has really watched; it is never cleaned again.
export const HISTORY_RECORD_KEY = "dop_history_opened"
const MAX_WORKS = 1000

type Stored = Record<string, readonly string[] | "keep">

export type HistoryRecord = {
  /** Episodes opened only by d-OP; null when the work must be left alone. */
  readonly openedBy: (workId: string) => Promise<ReadonlySet<string> | null>
  readonly add: (workId: string, partIds: readonly string[]) => Promise<void>
  readonly keep: (workId: string) => Promise<void>
}

/** Episode ids are the 5-digit work id plus a 3-digit episode number. Other
 *  shapes (rentals, specials) return null and are never cleaned. */
export function workOfPart(partId: string): string | null {
  return /^\d{8}$/.test(partId) ? partId.slice(0, 5) : null
}
export function partOfWork(workId: string, episode: number): string {
  return workId + String(episode).padStart(3, "0")
}

export function createHistoryRecord(area: {
  readonly get: (key: string) => Promise<Record<string, unknown>>
  readonly set: (values: Record<string, unknown>) => Promise<void>
}): HistoryRecord {
  const read = async (): Promise<Stored> =>
    ((await area.get(HISTORY_RECORD_KEY))[HISTORY_RECORD_KEY] ?? {}) as Stored
  const write = async (workId: string, value: Stored[string]): Promise<void> => {
    const { [workId]: _previous, ...rest } = await read()
    const entries = [...Object.entries(rest), [workId, value] as const].slice(-MAX_WORKS)
    await area.set({ [HISTORY_RECORD_KEY]: Object.fromEntries(entries) })
  }
  return {
    openedBy: async (workId) => {
      const entry = (await read())[workId]
      return entry === "keep" ? null : new Set(entry ?? [])
    },
    add: async (workId, partIds) => {
      const entry = (await read())[workId]
      if (entry !== "keep") await write(workId, [...new Set([...(entry ?? []), ...partIds])])
    },
    keep: (workId) => write(workId, "keep"),
  }
}
