#!/usr/bin/env node
/**
 * Copies the shared GitHub PR core into the two plugins that load it.
 *
 * The OpenCode plugin is bundled from its folder and the Claude mod is installed (and copied) from
 * its own folder, so neither can import a file outside it. Keeping one source and two generated
 * copies gives one place to edit without breaking either install.
 *
 * Usage:
 *   node scripts/sync-github-prs-core.mjs          write both copies
 *   node scripts/sync-github-prs-core.mjs --check  fail when a copy is stale
 */

import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const shared = join(root, "shared", "github-prs")

const copies = [
  {
    source: join(shared, "core.ts"),
    targets: [
      join(root, "opencode", "plugins", "pr-workbench", "src", "github.ts"),
      join(root, "claude", "plugins", "pr-workbench", "hooks", "github.ts"),
    ],
  },
  {
    source: join(shared, "demo-reviews.ts"),
    targets: [
      join(root, "opencode", "plugins", "pr-workbench", "src", "demo-reviews.ts"),
      join(root, "claude", "plugins", "pr-workbench", "hooks", "demo-reviews.ts"),
    ],
  },
]

const check = process.argv.includes("--check")
const stale = []

for (const copy of copies) {
  const banner = `/**
 * GENERATED FILE — do not edit here.
 *
 * Source: ${copy.source.slice(root.length + 1)}
 * Refresh both copies with: node scripts/sync-github-prs-core.mjs
 */

`
  const body = await readFile(copy.source, "utf8")
  const expected = banner + body

  for (const path of copy.targets) {
    if (check) {
      const current = await readFile(path, "utf8").catch(() => "")
      if (current !== expected) stale.push(path.slice(root.length + 1))
      continue
    }

    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, expected)
    console.log(`synced ${path.slice(root.length + 1)}`)
  }
}

if (!check) process.exit(0)

if (stale.length > 0) {
  console.error("github-prs core is out of date in:")
  for (const path of stale) console.error(`  ${path}`)
  console.error("\nRun: node scripts/sync-github-prs-core.mjs")
  process.exit(1)
}

console.log("github-prs core is in sync.")
