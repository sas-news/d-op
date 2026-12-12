import { describe, expect, it } from "vitest"
import releases from "../../src/data/releases.json"
import { SITE_VERSION } from "../../src/site-version"

describe("release notes", () => {
  it("latest release matches the site version and links to its GitHub release", () => {
    const latest = releases[0]
    expect(latest).toBeDefined()
    if (latest === undefined) return
    expect(latest.version).toBe(SITE_VERSION)
    expect(latest.url).toContain(`/releases/tag/v${SITE_VERSION}`)
    expect(latest.sections.length).toBeGreaterThan(0)
    expect(latest.sections.every((section) => section.items.length > 0)).toBe(true)
  })
})
