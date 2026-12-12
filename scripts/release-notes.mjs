#!/usr/bin/env node
// Canonical release-notes renderer. The website reads the same JSON, so the
// GitHub release body and the landing-page release section cannot drift.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const releases = JSON.parse(
  fs.readFileSync(path.join(root, "apps/web/src/data/releases.json"), "utf8"),
)
const requested = process.argv[2]
const release =
  requested === undefined ? releases[0] : releases.find((entry) => entry.version === requested)

if (release === undefined) {
  console.error(`release-notes: no release notes for ${requested ?? "<latest>"}`)
  process.exit(2)
}

const lines = [
  `## d-OP ${release.version}`,
  "",
  release.title,
  "",
  `**リリース日:** ${release.date}`,
  "",
]
for (const section of release.sections) {
  lines.push(`### ${section.heading}`, "")
  for (const item of section.items) lines.push(`- ${item}`)
  lines.push("")
}
lines.push(`GitHub Release: ${release.url}`)
console.log(lines.join("\n"))
