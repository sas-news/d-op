import { describe, expect, it } from "vitest"
import { episodeDurationMs, nameSkipRanges } from "../../src/domain/range"

const s = (type: string, start: number, end: number) => ({
  type,
  startMs: start * 1000,
  endMs: end * 1000,
})
const names = (
  chapters: Parameters<typeof nameSkipRanges>[0],
  duration?: Parameters<typeof nameSkipRanges>[1],
) => nameSkipRanges(chapters, duration).map((range) => range.name)

describe("skip-range naming", () => {
  // Chapter layouts observed on the live site (2026-12-30).
  it.each([
    ["ED only", [s("mainStory", 0, 1365), s("none", 1365, 1447)], ["ED"]],
    [
      "OP after a cold open",
      [s("avant", 0, 66), s("none", 66, 155), s("mainStory", 155, 1352), s("none", 1352, 1447)],
      ["OP", "ED"],
    ],
    [
      "OP starting after three minutes",
      [s("avant", 0, 202), s("none", 202, 291), s("mainStory", 291, 1437), s("none", 1437, 1446)],
      ["OP", "パート2"],
    ],
    [
      "shortened ED",
      [s("none", 0, 90), s("mainStory", 90, 1388), s("none", 1388, 1447)],
      ["OP", "ED"],
    ],
    ["nothing skippable", [s("mainStory", 0, 1421)], []],
  ])("%s", (_label, chapters, expected) => {
    expect(names(chapters, 1_447_000)).toEqual(expected)
    // Same answer without a reported length: names must not depend on timing.
    expect(names(chapters)).toEqual(expected)
  })

  it("keeps the intro card and the numbered fallback", () => {
    const chapters = [s("none", 0, 10), s("none", 600, 660), s("mainStory", 660, 1410)]
    expect(names(chapters)).toEqual(["イントロ", "パート2"])
  })

  it("does not call an opening ED in a short episode, nor two ranges OP", () => {
    expect(names([s("none", 0, 90), s("mainStory", 90, 300)])).toEqual(["OP"])
    expect(names([s("none", 0, 90), s("none", 400, 490), s("mainStory", 490, 1400)])).toEqual([
      "OP",
      "パート2",
    ])
  })

  it("prefers a valid reported length and orders by time", () => {
    expect(episodeDurationMs([s("mainStory", 0, 100)], 1_000_000)).toBe(1_000_000)
    expect(episodeDurationMs([s("mainStory", 0, 100)], Number.POSITIVE_INFINITY)).toBe(100_000)
    const ranges = nameSkipRanges([s("none", 1300, 1390), s("none", 0, 90)], 1_420_000)
    expect(ranges.map((range) => [range.startMs, range.name])).toEqual([
      [0, "OP"],
      [1_300_000, "ED"],
    ])
  })
})
