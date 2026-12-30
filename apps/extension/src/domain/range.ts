// Skip-range naming — the single place that turns d-Anime chapters into named
// ranges. d-Anime marks skippable sections only as type==='none' and never says
// which one is the OP or ED, so names are inferred from length and position.
// Every surface (♪ menu, seek markers, op-ed mode, work-page menu) goes through
// nameSkipRanges, so one episode can never show two different names.

export type ChapterRange = {
  readonly startMs: number
  readonly endMs: number
  readonly type?: string | undefined
}
export type NamedRange = { readonly startMs: number; readonly endMs: number; readonly name: string }

const OP_ED_MIN_MS = 75_000
const OP_ED_MAX_MS = 105_000
/** Shortened EDs exist (59 s observed); anything shorter is a card or teaser. */
const SHORT_ED_MIN_MS = 30_000
const INTRO_MAX_MS = 15_000
const ENDING_ZONE_MS = 300_000

/**
 * Episode length for naming: the player API's own value, else the end of the
 * last chapter (chapters cover the whole episode). Never the <video> element —
 * its duration arrives late, which used to freeze an ED as "パート2".
 */
export function episodeDurationMs(
  chapters: readonly ChapterRange[],
  reportedMs?: number | null,
): number {
  if (typeof reportedMs === "number" && Number.isFinite(reportedMs) && reportedMs > 0) {
    return reportedMs
  }
  return chapters.reduce((max, chapter) => Math.max(max, chapter.endMs), 0)
}

/** Skippable chapters in time order, named. */
export function nameSkipRanges(
  chapters: readonly ChapterRange[],
  reportedDurationMs?: number | null,
): NamedRange[] {
  const durationMs = episodeDurationMs(chapters, reportedDurationMs)
  const ranges = chapters
    .filter((chapter) => chapter.type === "none")
    .slice()
    .sort((a, b) => a.startMs - b.startMs)
  let opTaken = false
  return ranges.map(({ startMs, endMs }, index) => {
    const lengthMs = endMs - startMs
    const inEnding = startMs > durationMs / 2 && durationMs - endMs < ENDING_ZONE_MS
    const fullLength = lengthMs >= OP_ED_MIN_MS && lengthMs <= OP_ED_MAX_MS
    let name = `パート${index + 1}`
    if (lengthMs < INTRO_MAX_MS && startMs < INTRO_MAX_MS) name = "イントロ"
    else if (
      inEnding &&
      (fullLength ||
        (index === ranges.length - 1 && lengthMs >= SHORT_ED_MIN_MS && lengthMs < OP_ED_MIN_MS))
    )
      name = "ED"
    else if (fullLength && !opTaken) {
      name = "OP"
      opTaken = true
    }
    return { startMs, endMs, name }
  })
}
