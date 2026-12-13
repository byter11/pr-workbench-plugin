/**
 * GitHub pull requests for the Claude Desktop Code tab.
 *
 * A pane with two tabs: Pull Requests mirrors the GitHub pulls inbox for the session's repository,
 * and Reviews holds the reviews the model writes for the PRs picked with the Review button.
 *
 * Demo mode is on by default, so the pane draws the repository's fixtures without `gh`. Turn it off
 * in the plugin configuration (or with `/config`) to fetch live pull requests with the GitHub CLI.
 */

import type { EngineInterface, On, PluginOptions } from "claude-code"
import {
  ago,
  buildReviewPrompt,
  checkColor,
  checkLabel,
  checkSymbol,
  DEMO_REPOS,
  demoDiff,
  demoFile,
  demoResult,
  LIST_FIELDS,
  mapPull,
  nwoFromRemote,
  parseReview,
  reviewDecision,
  sections,
  type DiffHunk,
  type Finding,
  type FindingSeverity,
  type PullRequest,
  type PullsResult,
  type Section,
} from "./github"
import { DEMO_REVIEWS, demoPatch, demoSource, hasDemoSource } from "./demo-reviews"

const PANE = "github-prs"
const STORE_REVIEWS = "reviews"
const STORE_REPOS = "repos"
const STORE_DEMO_SEEDED = "demo-reviews-v1"
const STORE_TAB = "tab"

const CACHE_MS = 30_000
const IDENTITY_MS = 5 * 60_000
const REFRESH_MS = 60_000
const HEARTBEAT_MS = 15_000
const STALE_MS = 2 * 60_000
const MAX_PATCH = 180_000
const REVIEW_MAX_TOKENS = 4096
const REVIEW_TIMEOUT_MS = 5 * 60_000
const FINDING_WINDOW = 4

type Tab = "pulls" | "reviews"
type ReviewStatus = "queued" | "running" | "done" | "error"
type UpdatedWindow = "1d" | "1w" | "1m" | "3m" | "1y"

const UPDATED_WINDOWS: readonly { key: UpdatedWindow; label: string; days: number }[] = [
  { key: "1d", label: "1D", days: 1 },
  { key: "1w", label: "1W", days: 7 },
  { key: "1m", label: "1M", days: 30 },
  { key: "3m", label: "3M", days: 90 },
  { key: "1y", label: "1Y", days: 365 },
]

interface ReviewItem {
  id: string
  repo: string
  number: number
  title: string
  url: string
  status: ReviewStatus
  text?: string
  error?: string
  model?: string
  demo: boolean
  headRef?: string
  headOid?: string
  findings?: Finding[]
  createdAt: number
  updatedAt: number
}

interface Settings {
  demo: boolean
  repo?: string
  repos: string[]
  cardStyle: "plain" | "border"
}

interface Identity {
  at: number
  viewer: string
  teams: string[]
}

const settings: Settings = { demo: true, repos: [], cardStyle: "plain" }

let tab: Tab = "pulls"
let result: PullsResult | undefined
let loading = false
let error: string | undefined
let reviews: ReviewItem[] = []
let expanded: string | null = null
let identity: Identity | undefined
let cache: { at: number; repos: string[]; value: PullsResult } | undefined
let sessionRepo: string | undefined
let selectedRepos: string[] = []
let reposSelected = false
let knownRepos: string[] = []
let repoListLoading = false
let repoListError: string | undefined
let repoListRequested = false
let loadPromise: Promise<void> | null = null
let loadAgain = false
let loadScheduled = false
let lastLoad = 0
let updatedWithin: UpdatedWindow = "1m"

/** Which finding cards show their hunk, and how much extra context each side asks for. */
const openHunks = new Set<string>()
const collapsedSections = new Set<string>()
const contextExtra = new Map<string, { up: number; down: number }>()
const contextLines = new Map<string, string[]>()
const contextErrors = new Map<string, string>()

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function redraw($: EngineInterface): void {
  $.ui.invalidate("ui.render")
}

function demoMode(): boolean {
  return settings.demo !== false
}

function configuredRepos(): string[] {
  if (settings.repos.length > 0) return settings.repos
  const one = settings.repo
  return one ? [one] : []
}

/** The repositories the Pull Requests tab reads right now. */
function activeRepos(): string[] {
  if (demoMode()) return reposSelected ? selectedRepos : [...DEMO_REPOS]
  if (reposSelected) return selectedRepos

  const configured = configuredRepos()
  if (configured.length > 0) return configured

  return sessionRepo ? [sessionRepo] : []
}

/** A stable, key-safe label for one `owner/repo#number`. */
function repoSlug(repo: string): string {
  return repo.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

function rowKey(repo: string, number: number): string {
  return `${repoSlug(repo)}-${number}`
}

async function ensureSessionRepo($: EngineInterface): Promise<string | undefined> {
  if (sessionRepo || demoMode()) return sessionRepo
  try {
    sessionRepo = await resolveRepo($)
  } catch {
    // No GitHub origin: the Repos menu can still use configured repositories.
  }
  return sessionRepo
}

function sameRepos(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((repo, index) => repo === right[index])
}

function reviewID(repo: string, number: number): string {
  return `${repo}#${number}`
}

function isFinding(value: unknown): value is Finding {
  if (!value || typeof value !== "object") return false
  const finding = value as Record<string, unknown>

  return (
    (finding.severity === "blocking" || finding.severity === "major" || finding.severity === "minor") &&
    typeof finding.file === "string" &&
    typeof finding.title === "string" &&
    typeof finding.body === "string"
  )
}

function isReviewItem(value: unknown): value is ReviewItem {
  if (!value || typeof value !== "object") return false
  const item = value as Record<string, unknown>

  return (
    typeof item.id === "string" &&
    typeof item.repo === "string" &&
    typeof item.number === "number" &&
    typeof item.title === "string" &&
    typeof item.url === "string" &&
    (item.status === "queued" ||
      item.status === "running" ||
      item.status === "done" ||
      item.status === "error") &&
    (item.findings === undefined ||
      (Array.isArray(item.findings) && item.findings.every(isFinding))) &&
    typeof item.createdAt === "number" &&
    typeof item.updatedAt === "number"
  )
}

/** Runs once per event, after the event ends, so a slow `gh` or model call outlives a button press. */
function later($: EngineInterface, work: () => Promise<unknown>): void {
  $.clock.after(0, () => {
    void work().catch((cause) => {
      error = message(cause)
      redraw($)
    })
  })
}

async function saveReviews($: EngineInterface): Promise<void> {
  try {
    await $.store.set(STORE_REVIEWS, reviews)
  } catch (cause) {
    $.ui.toast(`Could not save reviews: ${message(cause)}`)
  }
}

async function loadSaved($: EngineInterface): Promise<void> {
  const saved = await $.store.get(STORE_REVIEWS)
  reviews = Array.isArray(saved) ? saved.filter(isReviewItem) : []

  // Reviews stored before findings existed still get cards from their bullets.
  for (const item of reviews) {
    if (item.findings === undefined && item.text) item.findings = parseReview(item.text).findings
  }

  // Older reviews predate the pull-request line links.
  for (const item of reviews) {
    if (item.findings?.length) await attachFindingURLs(item.repo, item.number, item.findings)
  }

  const savedTab = await $.store.get(STORE_TAB)
  if (savedTab === "pulls" || savedTab === "reviews") tab = savedTab

  if (!demoMode()) {
    const savedRepos = await $.store.get(STORE_REPOS)
    if (Array.isArray(savedRepos)) {
      selectedRepos = savedRepos
        .filter((value): value is string => typeof value === "string" && value.includes("/"))
        .map((value) => value.trim())
      reposSelected = true
    }
  }
}

/** Fills the demo with reviews generated once for the real fixture pull requests. */
async function seedDemoReviews($: EngineInterface): Promise<void> {
  if ((await $.store.get(STORE_DEMO_SEEDED)) === true) return

  const now = Date.now()
  let changed = false

  for (const fixture of DEMO_REVIEWS) {
    const id = reviewID(fixture.repo, fixture.number)
    if (reviews.some((item) => item.id === id)) continue

    const parsed = parseReview(fixture.text, fixture.patch)
    await attachFindingURLs(fixture.repo, fixture.number, parsed.findings)
    reviews.push({
      id,
      repo: fixture.repo,
      number: fixture.number,
      title: fixture.title,
      url: fixture.url,
      status: "done",
      text: parsed.markdown,
      findings: parsed.findings,
      demo: true,
      headRef: fixture.headRef,
      headOid: fixture.headOid,
      createdAt: now - fixture.ageMinutes * 60_000,
      updatedAt: now - fixture.ageMinutes * 60_000,
    })
    changed = true
  }

  if (changed) await saveReviews($)
  try {
    await $.store.set(STORE_DEMO_SEEDED, true)
  } catch {
    // Re-seeding next session is harmless.
  }
}

async function recoverStale($: EngineInterface, quiet = false): Promise<void> {
  const now = Date.now()
  let changed = false

  for (const item of reviews) {
    if (item.status !== "queued" && item.status !== "running") continue
    if (now - item.updatedAt < STALE_MS) continue

    item.status = "error"
    item.error = "Interrupted before it finished. Retry the review."
    item.updatedAt = now
    changed = true
  }

  if (!changed) return

  await saveReviews($)
  if (!quiet) redraw($)
}

async function heartbeat($: EngineInterface): Promise<void> {
  const now = Date.now()
  let changed = false

  for (const item of reviews) {
    if (item.status !== "queued" && item.status !== "running") continue
    item.updatedAt = now
    changed = true
  }

  if (changed) await saveReviews($)
}

function reviewsForActiveRepos(): ReviewItem[] {
  const repos = new Set(activeRepos())
  const isDemo = demoMode()
  const scoped = reposSelected || repos.size > 0

  return reviews
    .filter((item) => item.demo === isDemo && (!scoped || repos.has(item.repo)))
    .slice()
    .sort((left, right) => right.updatedAt - left.updatedAt)
}

function isBusy(item: ReviewItem | undefined): boolean {
  return !!item && (item.status === "queued" || item.status === "running")
}

function findingKey(item: ReviewItem, index: number): string {
  return `${rowKey(item.repo, item.number)}-${index}`
}

/** Drops the per-finding view state when a review is replaced or removed. */
function clearFindingState(item: ReviewItem): void {
  const prefix = `${rowKey(item.repo, item.number)}-`
  for (const key of [...openHunks]) if (key.startsWith(prefix)) openHunks.delete(key)
  for (const key of [...contextExtra.keys()]) if (key.startsWith(prefix)) contextExtra.delete(key)
  for (const key of [...contextErrors.keys()]) if (key.startsWith(prefix)) contextErrors.delete(key)
}



async function run(
  $: EngineInterface,
  argv: readonly string[],
  timeoutMs = 30_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const value = await $.process.run(argv, { timeoutMs })
    return { code: value.exitCode, stdout: value.stdout ?? "", stderr: value.stderr ?? "" }
  } catch (cause) {
    if (argv[0] === "gh") {
      throw new Error(`\`gh\` could not run (${message(cause)}). Install the GitHub CLI and run \`gh auth login\`.`)
    }
    if (argv[0] === "git") {
      throw new Error(`\`git\` could not run (${message(cause)}). Make sure it is installed and on PATH.`)
    }
    throw cause
  }
}

async function runOk(
  $: EngineInterface,
  argv: readonly string[],
  timeoutMs = 30_000,
): Promise<string> {
  const value = await run($, argv, timeoutMs)

  if (value.code !== 0) {
    const detail = (value.stderr || value.stdout).trim()
    throw new Error(detail || `\`${argv.join(" ")}\` exited with code ${value.code}.`)
  }

  return value.stdout
}

async function resolveRepo($: EngineInterface): Promise<string> {
  const cwd = await $.session.cwd()
  const remote = await runOk($, ["git", "-C", cwd, "remote", "get-url", "origin"])
  const repo = nwoFromRemote(remote)

  if (!repo) throw new Error(`${cwd} does not have a github.com origin remote.`)
  return repo
}

async function identityOf($: EngineInterface): Promise<{ viewer: string; teams: string[] }> {
  if (identity && Date.now() - identity.at < IDENTITY_MS) {
    return { viewer: identity.viewer, teams: identity.teams }
  }

  const [viewerRaw, teamsRaw] = await Promise.all([
    runOk($, ["gh", "api", "user", "--jq", ".login"]),
    runOk($, ["gh", "api", "user/teams", "--jq", ".[].slug"]).catch(() => ""),
  ])

  const viewer = viewerRaw.trim()
  const teams = teamsRaw
    .split("\n")
    .map((team) => team.trim())
    .filter(Boolean)

  identity = { at: Date.now(), viewer, teams }
  return { viewer, teams }
}

function failedPulls(
  repo: string | null,
  text: string,
  fetchedAt: number,
  repos: readonly string[] = repo ? [repo] : [],
): PullsResult {
  return { repo, repos, viewer: "", teams: [], pulls: [], error: text, fetchedAt }
}

async function fetchPulls($: EngineInterface, force: boolean): Promise<PullsResult> {
  const fetchedAt = Date.now()
  let repos = activeRepos()

  if (repos.length === 0) {
    const session = await ensureSessionRepo($)
    if (session) repos = [session]
  }

  if (repos.length === 0) {
    return { repo: null, repos: [], viewer: "", teams: [], pulls: [], fetchedAt }
  }

  const key = repos.slice().sort((left, right) => left.localeCompare(right))

  if (!force && cache && sameRepos(cache.repos, key) && fetchedAt - cache.at < CACHE_MS) {
    return cache.value
  }

  try {
    const who = await identityOf($)
    const errors: string[] = []

    const lists = await Promise.all(
      key.map(async (repo) => {
        try {
          const listRaw = await runOk(
            $,
            [
              "gh",
              "pr",
              "list",
              "-R",
              repo,
              "--state",
              "open",
              "--limit",
              "100",
              "--json",
              LIST_FIELDS,
            ],
            45_000,
          )

          const rows = JSON.parse(listRaw) as Array<Record<string, any>>
          return rows.map((row) => mapPull(row, repo))
        } catch (cause) {
          errors.push(`${repo}: ${message(cause)}`)
          return []
        }
      }),
    )

    const value: PullsResult = {
      repo: key[0] ?? null,
      repos: key,
      viewer: who.viewer,
      teams: who.teams,
      pulls: lists.flat(),
      ...(errors.length > 0
        ? {
            error: `${errors.join(" · ")} Run \`gh auth login\` if the GitHub CLI is not authenticated.`,
          }
        : {}),
      fetchedAt,
    }

    cache = { at: fetchedAt, repos: key, value }
    return value
  } catch (cause) {
    return failedPulls(
      repos[0] ?? null,
      `${message(cause)} Run \`gh auth login\` if the GitHub CLI is not authenticated.`,
      fetchedAt,
    )
  }
}

async function loadPulls($: EngineInterface, force: boolean): Promise<void> {
  if (loadPromise) {
    if (force) loadAgain = true
    return loadPromise
  }

  if (!force && result && Date.now() - lastLoad < CACHE_MS) return

  loading = true
  redraw($)

  loadPromise = (async () => {
    try {
      const value = demoMode() ? demoResult(activeRepos()) : await fetchPulls($, force)
      result = value
      error = value.error
      lastLoad = Date.now()
    } catch (cause) {
      error = message(cause)
    } finally {
      loading = false
      loadPromise = null
      redraw($)
    }
  })()

  await loadPromise

  if (loadAgain) {
    loadAgain = false
    await loadPulls($, true)
  }
}

async function pullDiff(
  $: EngineInterface,
  repo: string,
  number: number,
): Promise<{ patch: string; truncated: boolean }> {
  if (demoMode()) {
    const patch = demoPatch(repo, number)
    if (patch !== undefined) return { patch, truncated: false }
    return demoDiff()
  }

  const patch = await runOk(
    $,
    ["gh", "pr", "diff", String(number), "-R", repo, "--patch", "--color", "never"],
    60_000,
  )

  if (patch.length <= MAX_PATCH) return { patch, truncated: false }

  return {
    patch: `${patch.slice(0, MAX_PATCH)}\n\n[diff truncated by the github-prs Claude plugin]`,
    truncated: true,
  }
}

function noAnswer(value: Record<string, any>): string {
  if (value.reason === "api-error") {
    const status = value.status ? ` (${value.status})` : ""
    return `The model request failed${status}: ${value.error ?? "unknown API error"}`
  }

  return `The model returned no review text (${value.reason ?? "unknown reason"}).`
}

async function generateReview(
  $: EngineInterface,
  repo: string,
  pull: { number: number; title: string; url: string },
  id: string,
): Promise<void> {
  const item = reviews.find((entry) => entry.id === id)
  if (!item) return

  item.status = "running"
  item.error = undefined
  item.updatedAt = Date.now()
  await saveReviews($)
  redraw($)

  try {
    const model = (await $.session.model()).trim()
    if (!model) throw new Error("No model is selected. Pick one with /model and review again.")
    item.model = model

    const diff = await pullDiff($, repo, pull.number)
    const prompt = buildReviewPrompt({
      repo,
      pull,
      patch: diff.patch,
      truncated: diff.truncated,
      structured: true,
    })
    const reply = (await $.model.complete({
      model,
      prompt,
      maxTokens: REVIEW_MAX_TOKENS,
      timeoutMs: REVIEW_TIMEOUT_MS,
    })) as Record<string, any>

    if (!reply.isAnswered) throw new Error(noAnswer(reply))

    const parsed = parseReview(String(reply.text ?? ""), diff.patch)
    await attachFindingURLs(repo, pull.number, parsed.findings)
    item.status = "done"
    item.text = parsed.markdown
    item.findings = parsed.findings
    item.error = undefined
    item.updatedAt = Date.now()
    expanded = item.id
    await saveReviews($)
    redraw($)
    $.ui.toast(`Review ready for ${repo}#${pull.number}`)
  } catch (cause) {
    item.status = "error"
    item.error = message(cause)
    item.updatedAt = Date.now()
    await saveReviews($)
    redraw($)
    $.ui.toast(`Review failed for ${repo}#${pull.number}: ${message(cause)}`)
  }
}

async function startReview(
  $: EngineInterface,
  pull: {
    number: number
    title: string
    url: string
    repo?: string
    headRefName?: string
    headRefOid?: string
  },
): Promise<void> {
  const repo = pull.repo || activeRepos()[0]

  if (!repo) {
    $.ui.toast("Pick a repository from Repos, or open a session in a GitHub repository.")
    return
  }

  const id = reviewID(repo, pull.number)
  const existing = reviews.find((entry) => entry.id === id)
  if (isBusy(existing)) return

  const now = Date.now()
  const isDemo = demoMode()

  if (existing) {
    clearFindingState(existing)
    existing.status = "queued"
    existing.title = pull.title
    existing.url = pull.url
    existing.text = undefined
    existing.error = undefined
    existing.findings = undefined
    existing.demo = isDemo
    existing.headRef = pull.headRefName
    existing.headOid = pull.headRefOid
    existing.updatedAt = now
  } else {
    reviews.unshift({
      id,
      repo,
      number: pull.number,
      title: pull.title,
      url: pull.url,
      status: "queued",
      demo: isDemo,
      headRef: pull.headRefName,
      headOid: pull.headRefOid,
      createdAt: now,
      updatedAt: now,
    })
  }

  await saveReviews($)
  redraw($)

  $.clock.after(0, async () => {
    await generateReview($, repo, pull, id)
  })
}

async function removeReview($: EngineInterface, item: ReviewItem): Promise<void> {
  clearFindingState(item)
  reviews = reviews.filter((entry) => entry.id !== item.id)
  if (expanded === item.id) expanded = null

  await saveReviews($)
  redraw($)
}

function widgetView(ui: any): any {
  const { Box, Text } = ui
  const filtered = result ? withinUpdated(result.pulls, updatedWithin) : []
  const groups = result ? sections(filtered, result.viewer, result.teams) : []
  const count = groups.reduce((total, section) => total + section.pulls.length, 0)
  const reviewsCount = reviewsForActiveRepos().length

  return Box({
    flexDirection: "column",
    children: [
      Text({ children: ["Pull requests"], weight: "semibold" }),
      Text({
        dimColor: true,
        children: [
          result
            ? `${count} in the inbox · ${reviewsCount} review${reviewsCount === 1 ? "" : "s"}`
            : loading
              ? "Loading…"
              : "Open the pane to load",
        ],
      }),
    ],
  })
}

function tabButton(ui: any, $: EngineInterface, name: Tab, label: string, hotkey: string): any {
  const { Button } = ui

  return Button({
    key: `tab-${name}`,
    label,
    hotkey,
    plain: true,
    dimColor: tab !== name,
    onPress: () => {
      tab = name
      redraw($)
      void $.store.set(STORE_TAB, tab).catch(() => {})
    },
  })
}

function headerRow(ui: any, title: string, trailing: any): any {
  const { Box, Text } = ui

  return Box({
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    columnGap: 1,
    children: [
      Box({
        flexDirection: "row",
        alignItems: "center",
        columnGap: 1,
        children: [
          Text({ children: [title], weight: "semibold", wrap: "truncate-end" }),
          ...(demoMode() ? [Text({ dimColor: true, children: ["demo"] })] : []),
        ],
      }),
      ...(trailing ? [trailing] : []),
    ],
  })
}

function pullBadges(ui: any, pull: PullRequest): any[] {
  const { Text } = ui
  const badges: any[] = []
  const verdict = reviewDecision(pull)
  const verdictColor =
    verdict?.tone === "success" ? "success" : verdict?.tone === "danger" ? "error" : undefined

  if (pull.isDraft) {
    badges.push(Text({ color: "warning", children: ["Draft"] }))
  }

  if (verdict) {
    badges.push(Text({ color: verdictColor, children: [verdict.label] }))
  }

  if (pull.checks !== "none") {
    badges.push(
      Text({
        color: checkColor(pull.checks),
        children: [`${checkSymbol(pull.checks)} ${checkLabel(pull.checks)}`],
      }),
    )
  }

  for (const label of pull.labels.slice(0, 4)) {
    badges.push(Text({ dimColor: true, children: [label.name] }))
  }

  return badges
}

function pullRow(ui: any, $: EngineInterface, e: any, pull: PullRequest): any {
  const { Box, Text, Button, Link } = ui
  const repo = pull.repo ?? activeRepos()[0] ?? ""
  const item = reviews.find((entry) => entry.id === reviewID(repo, pull.number))
  const busy = isBusy(item)
  const age = ago(Date.parse(pull.updatedAt))
  const showRepo = (result?.repos?.length ?? 0) > 1
  const meta = [
    showRepo ? repo : "",
    pull.author || "unknown",
    `${pull.headRefName || "?"} → ${pull.baseRefName || "?"}`,
    age,
  ]
    .filter(Boolean)
    .join(" · ")

  return Box({
    flexDirection: "column",
    marginTop: 1,
    children: [
      Link({ href: pull.url, label: `#${pull.number}  ${pull.title}` }),
      Text({ dimColor: true, wrap: "truncate-end", children: [meta] }),
      Box({
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        columnGap: 1,
        children: [
          Box({
            flexDirection: "row",
            columnGap: 1,
            flexWrap: "wrap",
            children: pullBadges(ui, pull),
          }),
          Button({
            key: `review-${rowKey(repo, pull.number)}`,
            label: busy ? "Reviewing…" : "Review",
            plain: true,
            dimColor: busy,
            onPress: async () => {
              if (!busy) await startReview($, pull)
            },
          }),
        ],
      }),
    ],
  })
}

function sectionView(ui: any, $: EngineInterface, e: any, section: Section): any {
  const { Box, Text, Button } = ui
  const isCollapsed = collapsedSections.has(section.key)

  return Box({
    flexDirection: "column",
    marginTop: 1,
    children: [
      Box({
        flexDirection: "row",
        columnGap: 1,
        alignItems: "center",
        children: [
          Button({
            key: `section-${section.key}`,
            label: isCollapsed ? "\u25b8" : "\u25be",
            plain: true,
            onPress: () => {
              if (isCollapsed) collapsedSections.delete(section.key)
              else collapsedSections.add(section.key)
              redraw($)
            },
          }),
          Text({ size: "heading", weight: "semibold", children: [section.title] }),
          Text({ dimColor: true, children: [String(section.pulls.length)] }),
        ],
      }),
      ...(isCollapsed ? [] : section.pulls.map((pull) => pullRow(ui, $, e, pull))),
    ],
  })
}

function availableRepos(): string[] {
  if (demoMode()) return [...DEMO_REPOS]

  const repos = new Set<string>()

  for (const repo of [...knownRepos, ...activeRepos(), ...selectedRepos, ...configuredRepos()]) {
    if (repo && repo.includes("/")) repos.add(repo)
  }

  return [...repos].sort((left, right) => left.localeCompare(right))
}

async function saveRepoSelection($: EngineInterface): Promise<void> {
  try {
    await $.store.set(STORE_REPOS, selectedRepos)
  } catch {
    // The selection still works for this session.
  }
}

async function loadKnownRepos($: EngineInterface): Promise<void> {
  if (demoMode()) {
    knownRepos = [...DEMO_REPOS]
    redraw($)
    return
  }

  if (repoListLoading) return

  repoListLoading = true
  repoListError = undefined
  redraw($)

  try {
    await ensureSessionRepo($)
    const raw = await runOk(
      $,
      ["gh", "repo", "list", "--limit", "100", "--json", "nameWithOwner", "--jq", ".[].nameWithOwner"],
      60_000,
    )
    knownRepos = raw
      .split(/\r?\n/)
      .map((repo) => repo.trim())
      .filter((repo) => repo.includes("/"))
  } catch (cause) {
    repoListError = message(cause)
  } finally {
    repoListLoading = false
    redraw($)
  }
}

async function toggleRepo($: EngineInterface, repo: string): Promise<void> {
  const checked = reposSelected ? selectedRepos : activeRepos()
  const next = new Set(checked)

  if (next.has(repo)) next.delete(repo)
  else next.add(repo)

  selectedRepos = [...next].sort((left, right) => left.localeCompare(right))
  reposSelected = true
  if (!demoMode()) void saveRepoSelection($)
  redraw($)

  if (demoMode()) {
    result = demoResult(activeRepos())
    loading = false
    error = undefined
    lastLoad = Date.now()
    redraw($)
    return
  }

  later($, () => loadPulls($, true))
  redraw($)
}

function reposPicker(ui: any, $: EngineInterface): any {
  const { Box, Text, Button } = ui
  const checked = new Set(reposSelected ? selectedRepos : activeRepos())
  const repos = availableRepos()

  return Box({
    flexDirection: "row",
    columnGap: 1,
    flexWrap: "wrap",
    alignItems: "center",
    marginTop: 1,
    children: [
      ...repos.map((repo) =>
        Button({
          key: `repo-${repoSlug(repo)}`,
          label: `${checked.has(repo) ? "[x]" : "[ ]"} ${repo}`,
          plain: true,
          onPress: () => toggleRepo($, repo),
        }),
      ),
      ...(repos.length === 0 && !repoListLoading
        ? [
            Text({
              dimColor: true,
              children: ["No repositories. Open a GitHub session or set the repos option."],
            }),
          ]
        : []),
      ...(repoListLoading ? [Text({ dimColor: true, children: ["Loading repositories…"] })] : []),
      ...(repoListError ? [Text({ color: "error", children: [repoListError] })] : []),
    ],
  })
}

function updatedWindowLabel(window: UpdatedWindow): string {
  return UPDATED_WINDOWS.find((item) => item.key === window)?.label ?? "1M"
}

function withinUpdated(pulls: readonly PullRequest[], window: UpdatedWindow): PullRequest[] {
  const days = UPDATED_WINDOWS.find((item) => item.key === window)?.days ?? 30
  const cutoff = Date.now() - days * 86_400_000

  return pulls.filter((pull) => {
    const at = Date.parse(pull.updatedAt)
    return !Number.isFinite(at) || at >= cutoff
  })
}

function updatedFilter(ui: any, $: EngineInterface): any {
  const { Box, Text, Button } = ui

  return Box({
    flexDirection: "row",
    columnGap: 1,
    alignItems: "center",
    flexWrap: "wrap",
    marginTop: 1,
    children: [
      Text({ dimColor: true, children: ["Updated"] }),
      ...UPDATED_WINDOWS.map((window) =>
        Button({
          key: `updated-${window.key}`,
          label: updatedWithin === window.key ? `• ${window.label}` : window.label,
          plain: true,
          dimColor: updatedWithin !== window.key,
          onPress: () => {
            updatedWithin = window.key
            redraw($)
          },
        }),
      ),
    ],
  })
}

function pullsView(ui: any, $: EngineInterface, e: any): any {
  const { Box, Text, Button } = ui
  const repos = activeRepos()
  const scoped = repos.length > 0
  const allGroups = scoped && result ? sections(result.pulls, result.viewer, result.teams) : []
  const allTotal = allGroups.reduce((sum, section) => sum + section.pulls.length, 0)
  const visible = scoped && result ? withinUpdated(result.pulls, updatedWithin) : []
  const groups = result ? sections(visible, result.viewer, result.teams) : []
  const total = groups.reduce((sum, section) => sum + section.pulls.length, 0)

  return Box({
    flexDirection: "column",
    children: [
      headerRow(
        ui,
        "Pull requests",
        Button({
          key: "refresh",
          label: loading ? "Refreshing…" : "Refresh",
          plain: true,
          dimColor: loading,
          onPress: () => later($, () => loadPulls($, true)),
        }),
      ),
      reposPicker(ui, $),
      updatedFilter(ui, $),
      ...(!scoped
        ? [
            Text({
              dimColor: true,
              children: ["Select a repository above to see pull requests."],
            }),
          ]
        : [
            ...(error ? [Text({ color: "error", children: [error] })] : []),
            ...(loading && !result
              ? [Text({ dimColor: true, children: ["Loading pull requests…"] })]
              : []),
            ...(result && !error && groups.length === 0
              ? [
                  Text({
                    dimColor: true,
                    children: [
                      total === 0
                        ? allTotal > 0
                          ? `No pull requests updated in the last ${updatedWindowLabel(updatedWithin)}.`
                          : `No open pull requests in ${
                              (result.repos?.length ?? 0) > 1
                                ? `${result.repos!.length} repositories`
                                : result.repo ?? "this repository"
                            }.`
                        : (result.repos?.length ?? 0) > 1
                          ? "Nothing needs your attention in these repositories."
                          : "Nothing needs your attention in this repository.",
                    ],
                  }),
                ]
              : []),
            ...groups.map((section) => sectionView(ui, $, e, section)),
          ]),
      ...(demoMode()
        ? [
            Text({
              dimColor: true,
              children: ["Demo fixtures. Turn off demo mode in the plugin config for live PRs."],
            }),
          ]
        : []),
    ],
  })
}

function severityColor(severity: FindingSeverity): "error" | "warning" | "suggestion" {
  return severity === "blocking" ? "error" : severity === "major" ? "warning" : "suggestion"
}

/** The file at the pull request's head, at the finding's line. */
/** The finding title's link: the line in the pull request's Files changed view. */
function findingURL(item: ReviewItem, finding: Finding): string {
  if (finding.url) return finding.url
  return `https://github.com/${item.repo}/pull/${item.number}/files`
}

function findingSide(finding: Finding): "R" | "L" {
  if (!finding.hunk || finding.line === undefined) return "R"
  const added = finding.hunk.lines.some(
    (line) => line.kind !== "del" && line.newLine === finding.line,
  )
  return added ? "R" : "L"
}

/** GitHub's diff anchor is `diff-<sha256(path)>R<line>` or `L<line>` for removed lines. */
async function prLineURL(
  repo: string,
  number: number,
  file: string,
  line?: number,
  side: "R" | "L" = "R",
): Promise<string> {
  const base = `https://github.com/${repo}/pull/${number}/files`
  if (line === undefined) return base

  try {
    const subtle = (globalThis as any).crypto?.subtle
    const Encoder = (globalThis as any).TextEncoder
    if (!subtle || !Encoder) return `${base}#L${line}`

    const digest = await subtle.digest("SHA-256", new Encoder().encode(file))
    const hash = Array.from(new Uint8Array(digest) as Uint8Array)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")
    return `${base}#diff-${hash}${side}${line}`
  } catch {
    return `${base}#L${line}`
  }
}

async function attachFindingURLs(
  repo: string,
  number: number,
  findings: readonly Finding[],
): Promise<void> {
  await Promise.all(
    findings
      .filter((finding) => !finding.url)
      .map(async (finding) => {
        finding.url = await prLineURL(repo, number, finding.file, finding.line, findingSide(finding))
      }),
  )
}

function contextKey(item: ReviewItem, finding: Finding): string {
  const ref = item.headOid || item.headRef || "HEAD"
  return `${item.repo}@${ref}:${finding.file}`
}

function decodeBase64(value: string): string {
  const decode = (globalThis as any).atob as ((input: string) => string) | undefined
  const Decoder = (globalThis as any).TextDecoder as
    | (new () => { decode(input: Uint8Array): string })
    | undefined

  if (typeof decode !== "function" || Decoder === undefined) {
    throw new Error("This Claude Code build cannot decode file contents.")
  }

  const binary = decode(value.replace(/\s+/g, ""))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return new Decoder().decode(bytes)
}

/** Loads the finding's file at the PR head, for the context buttons. */
async function loadContextFile($: EngineInterface, item: ReviewItem, finding: Finding): Promise<void> {
  const cacheKey = contextKey(item, finding)
  if (contextLines.has(cacheKey)) return
  contextErrors.delete(cacheKey)

  try {
    let text: string | undefined

    if (item.demo) {
      text = demoSource(item.repo, item.number, finding.file) ?? demoFile(finding.file)
      if (text === undefined) throw new Error(`No demo source for ${finding.file}.`)
    } else {
      const ref = item.headOid || item.headRef
      if (!ref) throw new Error("This review has no head commit stored. Run it again to load context.")

      const path = finding.file.split("/").map((part: string) => encodeURIComponent(part)).join("/")
      const raw = await runOk(
        $,
        ["gh", "api", `repos/${item.repo}/contents/${path}?ref=${encodeURIComponent(ref)}`],
        30_000,
      )
      const body = JSON.parse(raw) as { content?: string; encoding?: string }

      if (body.encoding !== "base64" || !body.content) {
        throw new Error("GitHub did not return the file's text (it may be binary, removed, or too large).")
      }

      text = decodeBase64(body.content)
    }

    const fileLines = text.split(/\r?\n/)
    if (fileLines.length > 1 && fileLines[fileLines.length - 1] === "") fileLines.pop()
    contextLines.set(cacheKey, fileLines)
  } catch (cause) {
    contextErrors.set(cacheKey, message(cause))
  }

  redraw($)
}

function addContext(
  $: EngineInterface,
  item: ReviewItem,
  finding: Finding,
  index: number,
  side: "up" | "down",
): void {
  const key = findingKey(item, index)
  const extra = contextExtra.get(key) ?? { up: 0, down: 0 }
  const cacheKey = contextKey(item, finding)
  const source = contextLines.get(cacheKey)
  const hunk = finding.hunk
  const retry = contextErrors.has(cacheKey)

  if (!retry) {
    if (hunk) {
      const row = hunkTargetRow(hunk, finding.line)
      const hiddenAbove = Math.max(0, row - FINDING_WINDOW)
      const hiddenBelow = Math.max(0, hunk.lines.length - 1 - (row + FINDING_WINDOW))
      const hunkEnd = hunk.newStart + Math.max(hunk.newCount, 1) - 1
      const fileAbove = Math.max(0, hunk.newStart - 1)
      const fileBelow = source ? Math.max(0, source.length - hunkEnd) : 10
      const available = side === "up" ? hiddenAbove + fileAbove : hiddenBelow + fileBelow
      const next = Math.min(10, Math.max(0, available - extra[side]))
      if (next === 0) return
      contextExtra.set(key, { ...extra, [side]: extra[side] + next })
    } else {
      contextExtra.set(key, { ...extra, [side]: Math.min(extra[side] + 10, 200) })
    }
  }

  redraw($)

  if (source) return

  if (item.demo) {
    void loadContextFile($, item, finding)
    return
  }

  later($, () => loadContextFile($, item, finding))
}

function hunkTargetRow(hunk: DiffHunk, line?: number): number {
  if (line === undefined) return 0

  const exact = hunk.lines.findIndex((entry) =>
    entry.kind === "del" ? entry.oldLine === line : entry.newLine === line,
  )
  if (exact >= 0) return exact

  // A line the model cited slightly off still gets a window near it.
  let nearest = 0
  let distance = Number.POSITIVE_INFINITY

  hunk.lines.forEach((entry, index) => {
    for (const candidate of [entry.newLine, entry.oldLine]) {
      if (candidate === undefined) continue
      const delta = Math.abs(candidate - line)
      if (delta < distance) {
        distance = delta
        nearest = index
      }
    }
  })

  return nearest
}

function toggleHunk($: EngineInterface, key: string): void {
  if (openHunks.has(key)) openHunks.delete(key)
  else openHunks.add(key)
  redraw($)
}

/** Hunk rows from `from` to `to`, with a subtle green or red background. */
function hunkLines(ui: any, hunk: DiffHunk, from: number, to: number, prefix: string): any[] {
  const { Text } = ui
  const out: any[] = []

  for (let index = from; index <= to; index += 1) {
    const line = hunk.lines[index]
    if (!line) continue

    if (line.kind === "meta") {
      out.push(
        Text({
          key: `${prefix}-${index}`,
          mono: true,
          dimColor: true,
          wrap: "truncate-end",
          children: [line.text],
        }),
      )
      continue
    }

    const number = line.kind === "del" ? line.oldLine : line.newLine
    const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
    const background =
      line.kind === "add" ? "diffAddedDimmed" : line.kind === "del" ? "diffRemovedDimmed" : undefined

    out.push(
      Text({
        key: `${prefix}-${index}`,
        mono: true,
        backgroundColor: background,
        wrap: "truncate-end",
        children: [`${number === undefined ? "    " : String(number).padStart(4)} ${marker} ${line.text}`],
      }),
    )
  }

  return out
}

/** The visible window as text, line numbers and markers included. */
function findingCode(input: {
  hunk: DiffHunk
  source?: readonly string[]
  aboveStart: number
  aboveCount: number
  firstRow: number
  lastRow: number
  belowStart: number
  belowCount: number
}): string[] {
  const { hunk, source, aboveStart, aboveCount, firstRow, lastRow, belowStart, belowCount } = input
  const out: string[] = []

  if (source) {
    for (let offset = 0; offset < aboveCount; offset += 1) {
      const number = aboveStart + offset
      out.push(`${String(number).padStart(4)} │ ${source[number - 1] ?? ""}`)
    }
  }

  for (let index = firstRow; index <= lastRow; index += 1) {
    const line = hunk.lines[index]
    if (!line || line.kind === "meta") continue

    const number = line.kind === "del" ? line.oldLine : line.newLine
    const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
    out.push(`${number === undefined ? "    " : String(number).padStart(4)} ${marker} ${line.text}`)
  }

  if (source) {
    for (let offset = 0; offset < belowCount; offset += 1) {
      const number = belowStart + offset
      out.push(`${String(number).padStart(4)} │ ${source[number - 1] ?? ""}`)
    }
  }

  return out
}

/** Extra file lines above or below the hunk, with their real line numbers. */
function numberedLines(
  ui: any,
  lines: readonly string[],
  start: number,
  count: number,
  prefix: string,
): any[] {
  const { Text } = ui
  const out: any[] = []

  for (let offset = 0; offset < count; offset += 1) {
    const number = start + offset
    const text = lines[number - 1]
    if (text === undefined) break

    out.push(
      Text({
        key: `${prefix}-${number}`,
        mono: true,
        dimColor: true,
        wrap: "truncate-end",
        children: [`${String(number).padStart(4)} │ ${text}`],
      }),
    )
  }

  return out
}

/** One review comment: severity, linked file and line, body, hunk, and context controls. */
function findingCard(ui: any, $: EngineInterface, item: ReviewItem, finding: Finding, index: number): any {
  const { Box, Text, Button, Link, Markdown } = ui
  const key = findingKey(item, index)
  const color = severityColor(finding.severity)
  const hunkOpen = openHunks.has(key)
  const extra = contextExtra.get(key) ?? { up: 0, down: 0 }
  const cacheKey = contextKey(item, finding)
  const source = contextLines.get(cacheKey)
  const loadError = contextErrors.get(cacheKey)
  const hunk = finding.hunk

  const hunkEnd = hunk ? hunk.newStart + Math.max(hunk.newCount, 1) - 1 : 0
  const row = hunk ? hunkTargetRow(hunk, finding.line) : 0
  const hiddenAbove = hunk ? Math.max(0, row - FINDING_WINDOW) : 0
  const hiddenBelow = hunk ? Math.max(0, hunk.lines.length - 1 - (row + FINDING_WINDOW)) : 0
  const rowsUp = Math.min(extra.up, hiddenAbove)
  const rowsDown = Math.min(extra.down, hiddenBelow)
  const fileUpWanted = Math.max(0, extra.up - rowsUp)
  const fileDownWanted = Math.max(0, extra.down - rowsDown)
  const aboveAvailable = hunk ? Math.max(0, hunk.newStart - 1) : 0
  const belowAvailable = hunk && source ? Math.max(0, source.length - hunkEnd) : undefined
  const fileAbove = source ? Math.min(fileUpWanted, aboveAvailable) : 0
  const fileBelow = source ? Math.min(fileDownWanted, belowAvailable ?? 0) : 0
  const aboveStart = hunk && fileAbove > 0 ? Math.max(1, hunk.newStart - fileAbove) : 0
  const aboveCount = hunk && aboveStart > 0 ? hunk.newStart - aboveStart : 0
  const firstRow = hunk ? Math.max(0, row - FINDING_WINDOW - rowsUp) : 0
  const lastRow = hunk ? Math.min(hunk.lines.length - 1, row + FINDING_WINDOW + rowsDown) : 0
  const upRemaining = hunk ? hiddenAbove - rowsUp + (source ? aboveAvailable - fileAbove : 10) : 0
  const downRemaining = hunk ? hiddenBelow - rowsDown + (source ? (belowAvailable ?? 0) - fileBelow : 10) : 0
  const contextAvailable =
    !item.demo || hasDemoSource(item.repo, item.number, finding.file) || demoFile(finding.file) !== undefined
  const canExpandUp = hunk && contextAvailable ? upRemaining > 0 : false
  const canExpandDown = hunk && contextAvailable ? downRemaining > 0 : false
  const upStep = Math.min(10, upRemaining)
  const downStep = Math.min(10, downRemaining)

  const loading = (side: "up" | "down") =>
    Text({
      key: `${key}-ctx-${side}`,
      dimColor: true,
      children: [loadError ?? "Loading context…"],
    })

  const expander = (side: "up" | "down", step: number) =>
    Button({
      key: `ctx-${side}-${key}`,
      label: `   ${side === "up" ? "\u25b2" : "\u25bc"} ${step} lines`,
      plain: true,
      dimColor: true,
      onPress: () => addContext($, item, finding, index, side),
    })

  const copyCard = async (press: any) => {
    const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`
    const parts = [`${finding.severity.toUpperCase()}  ${location}`, "", finding.title]
    if (finding.body) parts.push("", finding.body)

    if (hunk) {
      const code = findingCode({
        hunk,
        source,
        aboveStart,
        aboveCount,
        firstRow,
        lastRow,
        belowStart: hunkEnd + 1,
        belowCount: fileBelow,
      })
      if (code.length > 0) parts.push("", ...code)
    }

    const copied = await $.ui.copy({ text: parts.join("\n"), surface: press?.surface })
    if (!copied.isCopied) $.ui.toast(`Could not copy: ${copied.reason ?? "clipboard unavailable"}`)
  }

  const bordered = settings.cardStyle === "border"

  return Box({
    key: `finding-${key}`,
    flexDirection: "column",
    ...(bordered ? { borderStyle: "round", borderColor: color, paddingX: 1 } : {}),
    marginTop: 1,
    children: [
      Box({
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        columnGap: 1,
        flexWrap: "wrap",
        children: [
          Box({
            flexDirection: "row",
            columnGap: 1,
            alignItems: "center",
            flexWrap: "wrap",
            children: [
              Text({ color, weight: "semibold", children: [finding.severity.toUpperCase()] }),
              Box({
                key: `finding-file-${key}`,
                children: [
                  Link({
                    href: findingURL(item, finding),
                    label: finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`,
                  }),
                ],
              }),
            ],
          }),
          Box({
            flexDirection: "row",
            columnGap: 1,
            alignItems: "center",
            children: [
              ...(hunk
                ? [
                    Button({
                      key: `hunk-${key}`,
                      label: "</>",
                      plain: true,
                      dimColor: !hunkOpen,
                      onPress: () => toggleHunk($, key),
                    }),
                  ]
                : []),
              Button({
                key: `copy-hunk-${key}`,
                label: "\u29c9",
                plain: true,
                onPress: copyCard,
              }),
            ],
          }),
        ],
      }),
      Text({ children: [finding.title], weight: "semibold", size: "heading", wrap: "wrap" }),
      ...(finding.body ? [Markdown({ text: finding.body })] : []),
      ...(hunkOpen && hunk
        ? [
            ...(canExpandUp ? [expander("up", upStep)] : []),
            ...(fileUpWanted > 0 && !source ? [loading("up")] : []),
            ...(fileAbove > 0 && source
              ? numberedLines(ui, source, aboveStart, aboveCount, `${key}-up`)
              : []),
            ...hunkLines(ui, hunk, firstRow, lastRow, `${key}-hunk`),
            ...(fileDownWanted > 0 && !source ? [loading("down")] : []),
            ...(fileBelow > 0 && source
              ? numberedLines(ui, source, hunkEnd + 1, fileBelow, `${key}-down`)
              : []),
            ...(canExpandDown ? [expander("down", downStep)] : []),
          ]
        : []),
    ],
  })
}

function reviewStatusLine(item: ReviewItem): { symbol: string; color: string; text: string } {
  if (item.status === "queued") {
    return { symbol: "\u25cb", color: "warning", text: "Queued…" }
  }

  if (item.status === "running") {
    return {
      symbol: "\u25f7",
      color: "warning",
      text: `Generating${item.model ? ` with ${item.model}` : ""}…`,
    }
  }

  if (item.status === "error") {
    return { symbol: "\u2715", color: "error", text: `Failed · ${ago(item.updatedAt)}` }
  }

  return { symbol: "\u2713", color: "success", text: `Reviewed · ${ago(item.updatedAt)}` }
}

function reviewCounts(findings: readonly Finding[]): string {
  const counts = { blocking: 0, major: 0, minor: 0 }
  for (const finding of findings) counts[finding.severity] += 1

  return [
    counts.blocking > 0 ? `${counts.blocking} blocking` : "",
    counts.major > 0 ? `${counts.major} major` : "",
    counts.minor > 0 ? `${counts.minor} minor` : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

/** Cuts a title to the room beside the row's icons. */
function shortTitle(text: string, columns: number): string {
  const room = Math.max(16, columns - 10)
  return text.length <= room ? text : `${text.slice(0, room - 1)}…`
}

function reviewRow(ui: any, $: EngineInterface, e: any, item: ReviewItem): any {
  const { Box, Text, Button, Link, Markdown } = ui
  const isOpen = expanded === item.id
  const busy = isBusy(item)
  const status = reviewStatusLine(item)
  const findings = item.findings ?? []
  const counts = reviewCounts(findings)
  const showRepo = activeRepos().length > 1
  const title = shortTitle(`#${item.number}  ${item.title}`, e?.props?.bodyColumns ?? 60)

  const retry = () =>
    Button({
      key: `retry-${rowKey(item.repo, item.number)}`,
      label: "↻",
      plain: true,
      dimColor: busy,
      onPress: async () => {
        if (busy) return
        const pull = result?.pulls.find(
          (candidate) => candidate.repo === item.repo && candidate.number === item.number,
        )
        await startReview($, {
          number: item.number,
          title: item.title,
          url: item.url,
          repo: item.repo,
          headRefName: pull?.headRefName ?? item.headRef,
          headRefOid: pull?.headRefOid ?? item.headOid,
        })
      },
    })

  const remove = () =>
    Button({
      key: `remove-${rowKey(item.repo, item.number)}`,
      label: "🗑",
      plain: true,
      onPress: async () => {
        await removeReview($, item)
      },
    })

  return Box({
    flexDirection: "column",
    marginTop: 1,
    children: [
      Box({
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        columnGap: 1,
        children: [
          Box({
            flexDirection: "row",
            columnGap: 1,
            alignItems: "center",
            flexShrink: 1,
            children: [
              Button({
                key: `review-toggle-${rowKey(item.repo, item.number)}`,
                label: isOpen ? "\u25be" : "\u25b8",
                plain: true,
                onPress: () => {
                  expanded = isOpen ? null : item.id
                  redraw($)
                },
              }),
              Text({ color: status.color, children: [status.symbol] }),
              Box({
                key: `review-title-${rowKey(item.repo, item.number)}`,
                children: [Link({ href: item.url, label: title })],
              }),
            ],
          }),
          Box({
            flexDirection: "row",
            columnGap: 1,
            alignItems: "center",
            children: [retry(), remove()],
          }),
        ],
      }),
      Text({
        dimColor: true,
        children: [[showRepo ? `${item.repo} · ` : "", status.text, counts ? ` · ${counts}` : ""].join("")],
      }),
      ...(isOpen
        ? [
            ...(item.error ? [Text({ color: "error", children: [item.error] })] : []),
            ...(busy && !item.text
              ? [Text({ dimColor: true, children: ["The review appears here when the model finishes."] })]
              : []),
            ...(findings.length > 0
              ? findings.map((finding, index) => findingCard(ui, $, item, finding, index))
              : item.status === "done" && item.text
                ? [Markdown({ key: `review-text-${rowKey(item.repo, item.number)}`, text: item.text })]
                : []),
          ]
        : []),
    ],
  })
}

function reviewsView(ui: any, $: EngineInterface, e: any): any {
  const { Box, Text } = ui
  const items = reviewsForActiveRepos()

  return Box({
    flexDirection: "column",
    children: [
      headerRow(ui, "Reviews", undefined),
      ...(items.length === 0
        ? [
            Text({ dimColor: true, children: ["No reviews yet."] }),
            Text({
              dimColor: true,
              children: ["Use Review on a pull request to generate one with the session's model."],
            }),
          ]
        : items.map((item) => reviewRow(ui, $, e, item))),
    ],
  })
}

function renderPane($: EngineInterface, e: any, next: any): any {
  if (e.requestId !== PANE) return next(e)

  const ui = $.ui.resolve(e)

  if (!demoMode() && !result && !loading && !loadScheduled) {
    loadScheduled = true
    later($, async () => {
      loadScheduled = false
      await loadPulls($, true)
    })
  }

  if (!demoMode() && !repoListRequested) {
    repoListRequested = true
    later($, () => loadKnownRepos($))
  }

  if (e.props.placement === "widget") return widgetView(ui)

  const { Box, Text } = ui
  const reviewsCount = reviewsForActiveRepos().length

  return Box({
    flexDirection: "column",
    children: [
      Box({
        flexDirection: "row",
        columnGap: 3,
        alignItems: "center",
        children: [
          tabButton(ui, $, "pulls", "Pull Requests", "1"),
          tabButton(ui, $, "reviews", "Reviews", "2"),
          ...(reviewsCount > 0 ? [Text({ dimColor: true, children: [String(reviewsCount)] })] : []),
        ],
      }),
      Text({ children: [" "] }),
      tab === "pulls" ? pullsView(ui, $, e) : reviewsView(ui, $, e),
    ],
  })
}

function startTimers($: EngineInterface): void {
  $.clock.every(HEARTBEAT_MS, () => {
    void heartbeat($).catch((cause) => {
      $.ui.log(`github-prs heartbeat: ${message(cause)}`)
    })
  })

  $.clock.every(REFRESH_MS, () => {
    void (async () => {
      await recoverStale($)
      const panes = await $.ui.panes()
      if (!panes.some((pane) => pane.id === PANE)) return
      if (demoMode()) {
        redraw($)
        return
      }
      await loadPulls($, false)
    })().catch((cause) => {
      $.ui.log(`github-prs refresh: ${message(cause)}`)
    })
  })
}

export function register(on: On, options: PluginOptions): void {
  const config = options ?? {}
  settings.demo = config.demo !== false
  settings.repo = typeof config.repo === "string" ? config.repo : undefined
  settings.cardStyle = config.cardStyle === "border" ? "border" : "plain"

  const rawRepos = config.repos
  const repoList = Array.isArray(rawRepos)
    ? rawRepos
    : typeof rawRepos === "string"
      ? rawRepos.split(/[\s,]+/)
      : []

  settings.repos = repoList
    .map((value) => String(value).trim())
    .filter((value) => value.includes("/"))

  on("session.start", async ($, e, next) => {
    try {
      await loadSaved($)
      await recoverStale($, true)

      if (demoMode()) {
        await seedDemoReviews($)
        result = demoResult(DEMO_REPOS)
      }
      startTimers($)
    } catch (cause) {
      // A broken store or timer costs the pane, never the session.
      $.ui.log(`github-prs session.start: ${message(cause)}`)
    }

    try {
      await $.command.register({
        name: "prs",
        description: "Open the GitHub pull requests and reviews pane",
      })
    } catch {
      // A taken command name only costs the slash command; the module still works.
    }

    return next(e)
  })

  on("command.run", { command: "prs" }, async ($) => {
    if (demoMode()) result = demoResult(DEMO_REPOS)

    const opened = await $.ui.open({
      id: PANE,
      title: "Pull Requests",
      focus: true,
      closeOnEscape: true,
      columns: 72,
      rows: 32,
    })

    if (opened.isPlaced && !demoMode()) later($, () => loadPulls($, true))

    return {}
  })

  on("ui.render", { component: "Pane" }, async ($, e, next) => renderPane($, e, next))
}
