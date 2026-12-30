// Which episodes the account has watched. Read-only: unlike the player API this
// leaves no trace in the viewing history (verified live 2026-12-30).
const VIEWED_PATH = "/animestore/rest/WS100107?workPartIdList="

/** Null when the answer is unusable (logged out, changed shape). */
export async function fetchViewedParts(
  partIds: readonly string[],
  fetchImpl: typeof fetch,
): Promise<ReadonlySet<string> | null> {
  const response = await fetchImpl(VIEWED_PATH + partIds.join("_"), {
    credentials: "same-origin",
    cache: "no-store",
  })
  const body = (await response.json()) as {
    readonly resultCd?: unknown
    readonly data?: { readonly workPartList?: unknown }
    readonly workPartList?: unknown
  } | null
  const list = body?.data?.workPartList ?? body?.workPartList
  if (body?.resultCd !== "00" || !Array.isArray(list) || list.length === 0) return null
  return new Set(
    (list as readonly { readonly workPartId?: unknown; readonly viewed?: unknown }[])
      .filter((entry) => entry.viewed === "1")
      .map((entry) => String(entry.workPartId)),
  )
}
