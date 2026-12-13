/**
 * GENERATED FILE — do not edit here.
 *
 * Source: shared/github-prs/core.ts
 * Refresh both copies with: node scripts/sync-github-prs-core.mjs
 */

/**
 * The pull request logic shared by the OpenCode plugin and the Claude Code mod.
 *
 * This file is the single source of truth: edit it here, then run
 * `node scripts/sync-github-prs-core.mjs` to refresh the copies the two hosts load.
 * `node scripts/sync-github-prs-core.mjs --check` fails when a copy is stale.
 *
 * Nothing here touches a host API. Everything is pure, so both hosts can share it unchanged:
 * `gh` row mapping, the six inbox sections, check and review badges, the review prompt, and the
 * demo fixtures. Host-specific pieces (drawing, process calls, storage, model calls, demo repo
 * names) stay in each plugin.
 */

export type CheckState = "success" | "failure" | "pending" | "none"

export interface ReviewRequest {
  kind: "User" | "Team" | string
  name: string
}

export interface PullLabel {
  name: string
  color?: string
}

export interface PullRequest {
  number: number
  title: string
  url: string
  /** `owner/repo` when one pane combines several repositories. */
  repo?: string
  isDraft: boolean
  author: string
  baseRefName: string
  headRefName: string
  updatedAt: string
  reviewDecision: string | null
  mergeable: string
  checks: CheckState
  reviewRequests: readonly ReviewRequest[]
  assignees: readonly string[]
  labels: readonly PullLabel[]
  headRefOid?: string
}

export interface PullsResult {
  repo: string | null
  /** Every repository the pulls came from, when more than one. */
  repos?: readonly string[]
  viewer: string
  teams: readonly string[]
  pulls: readonly PullRequest[]
  error?: string
  fetchedAt: number
}

export type SectionKey =
  | "needsReview"
  | "teamReview"
  | "drafts"
  | "waiting"
  | "needsAction"
  | "ready"

export const SECTION_TITLES: Record<SectionKey, string> = {
  needsReview: "Needs your review",
  teamReview: "Needs your team's review",
  drafts: "Your drafts",
  waiting: "Waiting for review or checks",
  needsAction: "Needs action",
  ready: "Ready to merge",
}

const SECTION_ORDER: SectionKey[] = [
  "needsReview",
  "teamReview",
  "drafts",
  "waiting",
  "needsAction",
  "ready",
]

export interface Section {
  key: SectionKey
  title: string
  pulls: readonly PullRequest[]
}

export const LIST_FIELDS = [
  "number",
  "title",
  "url",
  "isDraft",
  "author",
  "reviewDecision",
  "reviewRequests",
  "statusCheckRollup",
  "mergeable",
  "baseRefName",
  "headRefName",
  "headRefOid",
  "updatedAt",
  "labels",
  "assignees",
].join(",")

const FAILURE_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "ERROR",
])

/** Normalizes `gh pr list --json statusCheckRollup` into one state. */
export function checkState(checks: unknown): CheckState {
  if (!Array.isArray(checks) || checks.length === 0) return "none"

  let pending = false

  for (const raw of checks) {
    const check = raw as Record<string, unknown>
    const status = String(check.status ?? "").toUpperCase()
    const conclusion = String(check.conclusion ?? "").toUpperCase()
    const state = String(check.state ?? "").toUpperCase()

    if (FAILURE_CONCLUSIONS.has(conclusion) || state === "FAILURE" || state === "ERROR") return "failure"

    if (status && status !== "COMPLETED") pending = true
    if (state === "PENDING" || state === "EXPECTED") pending = true
  }

  return pending ? "pending" : "success"
}

export function checkLabel(state: CheckState): string {
  switch (state) {
    case "success":
      return "Checks passing"
    case "failure":
      return "Checks failing"
    case "pending":
      return "Checks running"
    default:
      return "No checks"
  }
}

/** Icon names for the OpenCode GUI, which draws the host's icon set. */
export function checkIcon(state: CheckState): "circle-check" | "circle-x" | "clock" | "dash" {
  switch (state) {
    case "success":
      return "circle-check"
    case "failure":
      return "circle-x"
    case "pending":
      return "clock"
    default:
      return "dash"
  }
}

/** Text stand-ins for hosts with no icon set, such as the Claude pane. */
export function checkSymbol(state: CheckState): string {
  switch (state) {
    case "success":
      return "\u2713"
    case "failure":
      return "\u2715"
    case "pending":
      return "\u25f7"
    default:
      return "\u2013"
  }
}

/** Theme color keys, as the Claude element tree names them. */
export function checkColor(state: CheckState): "success" | "error" | "warning" | "subtle" {
  switch (state) {
    case "success":
      return "success"
    case "failure":
      return "error"
    case "pending":
      return "warning"
    default:
      return "subtle"
  }
}

export type DecisionTone = "success" | "danger" | "neutral"

/** What GitHub's review decision means, in words and in a host-neutral tone. */
export function reviewDecision(pull: PullRequest): { label: string; tone: DecisionTone } | undefined {
  switch (pull.reviewDecision) {
    case "APPROVED":
      return { label: "Approved", tone: "success" }
    case "CHANGES_REQUESTED":
      return { label: "Changes requested", tone: "danger" }
    case "REVIEW_REQUIRED":
      return { label: "Review required", tone: "neutral" }
    default:
      return undefined
  }
}

function bucket(pull: PullRequest, viewer: string, teams: readonly string[]): SectionKey | null {
  const mine = !!viewer && pull.author === viewer
  const reviewRequestedFromMe =
    !!viewer && pull.reviewRequests.some((request) => request.kind !== "Team" && request.name === viewer)
  const reviewRequestedFromTeam = pull.reviewRequests.some(
    (request) => request.kind === "Team" && teams.includes(request.name),
  )
  const assigned = !!viewer && pull.assignees.includes(viewer)

  if (!pull.isDraft && reviewRequestedFromMe) return "needsReview"
  if (!pull.isDraft && reviewRequestedFromTeam) return "teamReview"
  if (mine && pull.isDraft) return "drafts"

  const failing = pull.checks === "failure"
  const approved = pull.reviewDecision === "APPROVED"
  const blocking =
    pull.reviewDecision === "CHANGES_REQUESTED" || pull.mergeable === "CONFLICTING" || failing
  const involved = mine || reviewRequestedFromMe || reviewRequestedFromTeam || assigned

  if (assigned || (involved && blocking)) return "needsAction"
  if (!mine) return null

  if (approved && (pull.checks === "success" || pull.checks === "none")) return "ready"
  return "waiting"
}

/** Groups PRs into the GitHub pulls-inbox sections, newest activity first. */
export function sections(pulls: readonly PullRequest[], viewer: string, teams: readonly string[]): Section[] {
  const grouped = new Map<SectionKey, PullRequest[]>()

  for (const pull of pulls) {
    const key = bucket(pull, viewer, teams)
    if (!key) continue

    const list = grouped.get(key) ?? []
    list.push(pull)
    grouped.set(key, list)
  }

  return SECTION_ORDER.filter((key): key is SectionKey => key in SECTION_TITLES)
    .map((key) => ({
      key,
      title: SECTION_TITLES[key],
      pulls: (grouped.get(key) ?? []).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    }))
    .filter((section) => section.pulls.length > 0)
}

/** Parses `git remote get-url origin` values into `owner/repo`. */
export function nwoFromRemote(remote: string): string | null {
  const value = remote.trim().replace(/\.git$/, "")
  const match = /github\.com[:/]([^/]+)\/([^/]+)$/.exec(value)
  return match ? `${match[1]}/${match[2]}` : null
}

/** Maps one `gh pr list --json` row into the panel's shape. */
export function mapPull(row: Record<string, any>, repo?: string): PullRequest {
  return {
    number: Number(row.number),
    title: String(row.title ?? ""),
    url: String(row.url ?? ""),
    repo,
    isDraft: row.isDraft === true,
    author: String(row.author?.login ?? ""),
    baseRefName: String(row.baseRefName ?? ""),
    headRefName: String(row.headRefName ?? ""),
    headRefOid: row.headRefOid ? String(row.headRefOid) : undefined,
    updatedAt: String(row.updatedAt ?? ""),
    reviewDecision: row.reviewDecision ? String(row.reviewDecision) : null,
    mergeable: String(row.mergeable ?? "UNKNOWN"),
    checks: checkState(row.statusCheckRollup),
    reviewRequests: Array.isArray(row.reviewRequests)
      ? row.reviewRequests
          .map((request: Record<string, any>) => ({
            kind: request.__typename === "Team" ? "Team" : "User",
            name: String(
              request.__typename === "Team"
                ? request.slug ?? request.name ?? ""
                : request.login ?? request.name ?? "",
            ),
          }))
          .filter((request: { name: string }) => request.name.length > 0)
      : [],
    assignees: Array.isArray(row.assignees)
      ? row.assignees.map((assignee: Record<string, any>) => String(assignee.login ?? "")).filter(Boolean)
      : [],
    labels: Array.isArray(row.labels)
      ? row.labels.map((label: Record<string, any>) => ({
          name: String(label.name ?? ""),
          color: label.color ? String(label.color) : undefined,
        }))
      : [],
  }
}

/** Relative age for a timestamp, as both panels' compact rows show it. */
export function ago(time: number): string {
  if (!Number.isFinite(time)) return ""
  const minutes = Math.floor(Math.max(0, Date.now() - time) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`

  return `${Math.floor(hours / 24)}d ago`
}

/** Generic review instructions; edit this to change what the model is asked for. */
export function buildReviewPrompt(input: {
  repo: string
  pull: { number: number; title: string; url: string }
  patch: string
  truncated: boolean
  /** Ask for the fenced findings block the review pane parses into cards. */
  structured?: boolean
}): string {
  const { repo, pull, patch, truncated, structured } = input

  return `You are reviewing GitHub pull request #${pull.number} "${pull.title}" in ${repo}.
The PR is at ${pull.url}.

Review the diff below as a senior engineer. Focus on correctness, security, performance, and maintainability.
Do not use tools. Do not modify files. Reply in Markdown with exactly these sections:

## Summary
A short paragraph describing what the change does.

## Findings
Bullet points for every issue you find, each prefixed with **blocking**, **major**, or **minor**.
Include the file and line when you can infer them from the diff. Write "None" when you find nothing.

## Suggestions
Optional non-blocking improvements and test ideas.

## Verdict
One of Approve, Request changes, or Comment, followed by one sentence of justification.${
    truncated ? "\n\nThe diff was truncated because it is very large; say what you could not inspect." : ""
  }
${
  structured
    ? `
After the Markdown, add one fenced block named findings holding JSON in exactly this shape, and nothing after it:

\`\`\`findings
{"findings":[{"severity":"blocking","file":"path/to/file.ts","line":42,"title":"Short title","body":"What is wrong and how to fix it."}]}
\`\`\`

Use blocking, major, or minor for severity. "file" is the path from the diff, "line" is the line number in the new version of the file, and "body" is one or two sentences. Repeat one object per finding in the Findings section. Use {"findings":[]} when there are none.
`
    : ""
}
\`\`\`diff
${patch}
\`\`\``
}

/** One line inside a diff hunk, ready to draw. */
export interface DiffLine {
  kind: "context" | "add" | "del" | "meta"
  text: string
  oldLine?: number
  newLine?: number
}

/** One `@@` hunk from a unified diff. */
export interface DiffHunk {
  file: string
  header: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: DiffLine[]
}

export type FindingSeverity = "blocking" | "major" | "minor"

/** One review comment, with the diff hunk it points at when the review found one. */
export interface Finding {
  severity: FindingSeverity
  file: string
  line?: number
  title: string
  body: string
  hunk?: DiffHunk
  /** A link to the line in the pull request's Files changed view. */
  url?: string
}

/** Strips the `a/` or `b/` prefix and a trailing tab timestamp from a diff path. */
function cleanPath(value: string): string {
  let path = value.trim()
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
  path = (path.split("\t")[0] ?? path).trim().replace(/^\.\//, "")
  if (path.startsWith("a/") || path.startsWith("b/")) path = path.slice(2)
  return path === "/dev/null" ? "" : path
}

function sameFile(left: string, right: string): boolean {
  const a = cleanPath(left)
  const b = cleanPath(right)
  if (!a || !b) return false
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

/** Parses a unified diff into per-file hunks, with old and new line numbers. */
export function parsePatch(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = []
  const lines = patch.split(/\r?\n/)

  let file = ""
  let minusFile = ""
  let current: DiffHunk | undefined
  let oldLine = 0
  let newLine = 0

  for (const line of lines) {
    if (line.startsWith("--- ")) {
      minusFile = cleanPath(line.slice(4))
      continue
    }

    if (line.startsWith("+++ ")) {
      const plus = cleanPath(line.slice(4))
      file = plus || minusFile
      current = undefined
      continue
    }

    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header) {
      const oldStart = Number(header[1])
      const oldCount = header[2] === undefined ? 1 : Number(header[2])
      const newStart = Number(header[3])
      const newCount = header[4] === undefined ? 1 : Number(header[4])

      current = { file, header: line, oldStart, oldCount, newStart, newCount, lines: [] }
      hunks.push(current)
      oldLine = oldStart
      newLine = newStart
      continue
    }

    if (!current) continue

    if (line.startsWith("\\")) {
      current.lines.push({ kind: "meta", text: line })
      continue
    }

    if (line.startsWith("+")) {
      current.lines.push({ kind: "add", text: line.slice(1), newLine })
      newLine += 1
      continue
    }

    if (line.startsWith("-")) {
      current.lines.push({ kind: "del", text: line.slice(1), oldLine })
      oldLine += 1
      continue
    }

    if (line.startsWith(" ")) {
      current.lines.push({ kind: "context", text: line.slice(1), oldLine, newLine })
      oldLine += 1
      newLine += 1
    }
  }

  return hunks
}

/** Picks the hunk a finding points at, preferring the one holding its line. */
export function hunkFor(
  hunks: readonly DiffHunk[],
  file: string,
  line?: number,
): DiffHunk | undefined {
  const inFile = hunks.filter((hunk) => sameFile(hunk.file, file))
  if (inFile.length === 0) return undefined

  if (line !== undefined && Number.isFinite(line)) {
    const holding = inFile.find(
      (hunk) =>
        line >= hunk.newStart && line < hunk.newStart + Math.max(hunk.newCount, 1),
    )
    if (holding) return holding

    const holdingOld = inFile.find(
      (hunk) => line >= hunk.oldStart && line < hunk.oldStart + Math.max(hunk.oldCount, 1),
    )
    if (holdingOld) return holdingOld

    return inFile
      .slice()
      .sort((left, right) => distanceTo(left, line) - distanceTo(right, line))[0]
  }

  return inFile[0]
}

function distanceTo(hunk: DiffHunk, line: number): number {
  const start = hunk.newStart
  const end = hunk.newStart + Math.max(hunk.newCount, 1) - 1
  if (line < start) return start - line
  if (line > end) return line - end
  return 0
}

function severityOf(value: string): FindingSeverity | undefined {
  const text = value.toLowerCase()
  if (text.includes("block") || text.includes("critical") || text === "high") return "blocking"
  if (text.includes("major") || text.includes("medium") || text.includes("moderate")) return "major"
  if (text.includes("minor") || text.includes("low") || text.includes("nit")) return "minor"
  return undefined
}

function firstLine(value: string): string {
  return value.split(/\r?\n/)[0]?.slice(0, 120) ?? ""
}

function normalizeFinding(value: Record<string, any>): Finding | undefined {
  const severity = severityOf(String(value.severity ?? value.level ?? value.kind ?? ""))
  if (!severity) return undefined

  const file = cleanPath(String(value.file ?? value.path ?? value.filename ?? "").replace(/`/g, ""))
  if (!file) return undefined

  const rawLine = Number(value.line ?? value.startLine ?? value.lineNumber ?? NaN)
  const body = String(value.body ?? value.message ?? value.description ?? value.detail ?? "").trim()
  const title = String(value.title ?? value.summary ?? "").trim() || firstLine(body) || "Finding"

  return {
    severity,
    file,
    line: Number.isFinite(rawLine) && rawLine > 0 ? Math.trunc(rawLine) : undefined,
    title,
    body,
  }
}

const SEVERITY_BULLET = /\b(blocking|major|minor)\b/i

/** Pulls findings out of the Markdown bullets when the model skipped the JSON block. */
function bulletFindings(text: string): Finding[] {
  const findings: Finding[] = []
  let current: Finding | undefined

  const flush = () => {
    if (current) findings.push(current)
    current = undefined
  }

  for (const line of text.split(/\r?\n/)) {
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
    if (!bullet) {
      if (current && line.trim() && !line.trim().startsWith("#")) {
        current.body = current.body ? `${current.body}\n${line.trim()}` : line.trim()
      }
      continue
    }

    flush()
    const content = bullet[1] ?? ""
    const severity = severityOf(SEVERITY_BULLET.exec(content)?.[1] ?? "")
    if (!severity) continue

    const location = /\b([A-Za-z0-9_@.-]+\/[A-Za-z0-9_@./-]+\.[A-Za-z0-9]+):(\d+)\b/.exec(content)
    if (!location) continue

    const cleaned = content
      .replace(/\*\*(?:blocking|major|minor)\*\*/i, "")
      .replace(/[`~]?[A-Za-z0-9_@.-]+\/[A-Za-z0-9_@./-]+\.[A-Za-z0-9]+:\d+[`~]?/, "")
      .replace(/^[\s—–:-]+/, "")
      .trim()

    current = {
      severity,
      file: location[1] ?? "",
      line: Number(location[2]),
      title: cleaned || "Finding",
      body: "",
    }
  }

  flush()
  return findings
}

function splitFindings(text: string): { markdown: string; findings: Finding[] } {
  const fence = /```([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g
  let chosen: { start: number; end: number; findings: Finding[] } | undefined
  let match: RegExpExecArray | null

  while ((match = fence.exec(text)) !== null) {
    const tag = (match[1] ?? "").toLowerCase()
    const body = match[2] ?? ""
    if (tag !== "findings" && !body.includes('"findings"')) continue

    try {
      const parsed = JSON.parse(body) as { findings?: unknown }
      if (!Array.isArray(parsed.findings)) continue

      const findings = parsed.findings
        .map((value) => normalizeFinding(value as Record<string, any>))
        .filter((value): value is Finding => value !== undefined)

      chosen = { start: match.index, end: match.index + match[0].length, findings }
    } catch {
      // Not our block; keep looking, then fall back to the bullets.
    }
  }

  if (chosen) {
    const markdown = (text.slice(0, chosen.start) + text.slice(chosen.end)).trim()
    return { markdown, findings: chosen.findings }
  }

  return { markdown: text.trim(), findings: bulletFindings(text) }
}

/**
 * Splits a model review into the Markdown to show and the findings to draw as cards.
 * Each finding gets its diff hunk when `patch` holds the file and line.
 */
export function parseReview(text: string, patch = ""): { markdown: string; findings: Finding[] } {
  const { markdown, findings } = splitFindings(text)
  if (!patch) return { markdown, findings }

  const hunks = parsePatch(patch)
  return {
    markdown,
    findings: findings.map((finding) => ({
      ...finding,
      hunk: hunkFor(hunks, finding.file, finding.line),
    })),
  }
}

/** The file the demo diff changes, for the context buttons in demo mode. */
export const DEMO_FILE = "app/src/main/java/dev/rsswidget/data/FeedRepository.kt"

/** The demo file at the pull request's head, aligned with the demo diff's line numbers. */
export function demoFile(path: string): string | undefined {
  if (cleanPath(path) !== DEMO_FILE) return undefined

  return `/*
 * Copyright 2026 RSS Widget contributors
 * SPDX-License-Identifier: Apache-2.0
 */
package dev.rsswidget.data

import dev.rsswidget.model.Feed
import dev.rsswidget.model.Item
import dev.rsswidget.net.FeedApi
import java.time.Clock
import java.time.Duration
import java.time.Instant

/**
 * Loads a feed's items and remembers when they were last fetched.
 *
 * The widget asks for a feed's items on every resize, so the last successful
 * response is kept for the life of the process.
 */
class FeedRepository(
    private val api: FeedApi,
    private val clock: Clock,
) {
    private val cache = mutableMapOf<String, List<Item>>()

    suspend fun refresh(feed: Feed): List<Item> {
        cache[feed.id]?.let { return it }

        val items = try {
            api.items(feed.url)
        } catch (error: Throwable) {
            emptyList()
        }

        cache[feed.id] = items
        return items
    }

    fun isStale(feed: Feed, now: Instant = clock.instant()): Boolean =
        Duration.between(feed.fetchedAt, now) > feed.interval

    fun invalidate(feed: Feed) {
        cache.remove(feed.id)
    }
}

/** The widget owns one repository per account and swaps it on sign-out. */
class FeedRepositoryHolder(var repository: FeedRepository) {
    fun swap(next: FeedRepository) {
        repository = next
    }

    suspend fun refresh(feed: Feed): List<Item> = repository.refresh(feed)

    fun invalidate(feed: Feed) {
        repository.invalidate(feed)
    }
}

/** The repository the widget starts with, before an account is chosen. */
fun emptyFeedRepository(api: FeedApi, clock: Clock): FeedRepository =
    FeedRepository(api, clock)
`
}

export const DEMO_VIEWER = "byter11"
export const DEMO_TEAMS = ["core"]

/** The real repositories the demo snapshots come from. */
export const DEMO_REPOS = ["kubernetes/kubernetes", "kubernetes/minikube"] as const

function demoAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString()
}

function demoPull(input: {
  repo: string
  number: number
  title: string
  author: string
  headRefName: string
  headRefOid?: string
  updatedAt: string
  isDraft?: boolean
  reviewDecision?: string | null
  mergeable?: string
  checks?: CheckState
  reviewRequests?: ReviewRequest[]
  labels?: PullLabel[]
  baseRefName?: string
}): PullRequest {
  return {
    repo: input.repo,
    number: input.number,
    title: input.title,
    url: `https://github.com/${input.repo}/pull/${input.number}`,
    isDraft: input.isDraft ?? false,
    author: input.author,
    baseRefName: input.baseRefName ?? "master",
    headRefName: input.headRefName,
    headRefOid: input.headRefOid,
    updatedAt: input.updatedAt,
    reviewDecision: input.reviewDecision ?? null,
    mergeable: input.mergeable ?? "MERGEABLE",
    checks: input.checks ?? "success",
    reviewRequests: input.reviewRequests ?? [],
    assignees: [],
    labels: input.labels ?? [],
  }
}

/** Real open pull requests from kubernetes/kubernetes, with demo-only inbox states. */
function kubernetesDemoPulls(): PullRequest[] {
  const repo = "kubernetes/kubernetes"

  return [
    demoPull({
      repo,
      number: 144916,
      title: "apiextensions: scope listType ratcheting to lists already invalid",
      author: "AshrafAhmed9",
      headRefName: "fix/crd-listtype-ratchet-scope",
      headRefOid: "44c56adfdb65a8f5daf432d4bf215eadcded4e93",
      updatedAt: demoAgo(12),
      reviewDecision: "REVIEW_REQUIRED",
      checks: "pending",
      reviewRequests: [{ kind: "User", name: DEMO_VIEWER }],
      labels: [
        { name: "kind/bug", color: "e11d21" },
        { name: "sig/api-machinery", color: "d2b48c" },
        { name: "release-note", color: "c2e0c6" },
        { name: "size/L", color: "ee9900" },
      ],
    }),
    demoPull({
      repo,
      number: 144915,
      title: "clientcmd: ignore empty KUBECONFIG paths",
      author: DEMO_VIEWER,
      headRefName: "fix/skip-empty-kubeconfig-paths",
      headRefOid: "1b74bb1ccd62ec1a793b3e006bd9e81b9761f13a",
      updatedAt: demoAgo(45),
      checks: "pending",
      labels: [
        { name: "kind/bug", color: "e11d21" },
        { name: "sig/api-machinery", color: "d2b48c" },
        { name: "release-note", color: "c2e0c6" },
      ],
    }),
    demoPull({
      repo,
      number: 144914,
      title: "Reuse numeric target ports when reconciling EndpointSlices",
      author: DEMO_VIEWER,
      headRefName: "perf/endpointslice-reuse-numeric-ports",
      headRefOid: "e5b6ef175ffc34635690f0065200a5b06a40fd56",
      updatedAt: demoAgo(70),
      reviewDecision: "CHANGES_REQUESTED",
      checks: "failure",
      labels: [
        { name: "sig/network", color: "d2b48c" },
        { name: "kind/cleanup", color: "c7def8" },
        { name: "release-note", color: "c2e0c6" },
      ],
    }),
    demoPull({
      repo,
      number: 144911,
      title: "Don't record ownership of dropped fields for pods/resize and pods/ephemeralcontainers",
      author: "AshrafAhmed9",
      headRefName: "ssa-resize-reset-fields",
      headRefOid: "8ea954fef260cfaacda67ad0871a062702c7d125",
      updatedAt: demoAgo(30),
      labels: [
        { name: "kind/bug", color: "e11d21" },
        { name: "area/test", color: "0052cc" },
        { name: "sig/node", color: "d2b48c" },
      ],
    }),
  ]
}

/** Real open pull requests from kubernetes/minikube, with demo-only inbox states. */
function minikubeDemoPulls(): PullRequest[] {
  const repo = "kubernetes/minikube"

  return [
    demoPull({
      repo,
      number: 24254,
      title: "tools: add pinned Sonobuoy installer for conformance tests",
      author: "huadeng408",
      headRefName: "tools/sonobuoy-installer",
      headRefOid: "5fc39b2ada14df31a8345d8efaa61a559d90739b",
      updatedAt: demoAgo(90),
      reviewDecision: "REVIEW_REQUIRED",
      checks: "success",
      reviewRequests: [{ kind: "Team", name: "core" }],
      labels: [
        { name: "cncf-cla: yes", color: "bfe5bf" },
        { name: "size/L", color: "ee9900" },
        { name: "needs-ok-to-test", color: "b60205" },
      ],
    }),
    demoPull({
      repo,
      number: 24249,
      title: "qemu, image load: fall back to QMP without pidfile and require running node",
      author: DEMO_VIEWER,
      headRefName: "fix/24229-qemu-image-load",
      headRefOid: "8afea64bfba584d67e1ec13113235249bc437127",
      updatedAt: demoAgo(120),
      isDraft: true,
      checks: "pending",
      labels: [
        { name: "do-not-merge/work-in-progress", color: "e11d21" },
        { name: "size/M", color: "eebb00" },
        { name: "needs-ok-to-test", color: "b60205" },
      ],
    }),
    demoPull({
      repo,
      number: 24253,
      title: "site: Add htmltest internal link checking",
      author: DEMO_VIEWER,
      headRefName: "site-htmltest-linkcheck",
      headRefOid: "832c67cb8bc98d04e46ad2437d1dbab286dadfb3",
      updatedAt: demoAgo(180),
      mergeable: "CONFLICTING",
      labels: [
        { name: "cncf-cla: yes", color: "bfe5bf" },
        { name: "size/M", color: "eebb00" },
        { name: "needs-ok-to-test", color: "b60205" },
      ],
    }),
    demoPull({
      repo,
      number: 24251,
      title: "site: use relref for internal docs links",
      author: DEMO_VIEWER,
      headRefName: "docs-relref-internal-links",
      headRefOid: "2f0ee3e4f09f6944fdd1843e099f20e17ec3b72c",
      updatedAt: demoAgo(60 * 24 * 20),
      reviewDecision: "APPROVED",
      labels: [
        { name: "cncf-cla: yes", color: "bfe5bf" },
        { name: "size/L", color: "ee9900" },
        { name: "needs-ok-to-test", color: "b60205" },
      ],
    }),
  ]
}

/** The synthetic feed-widget fixtures, kept for hosts that use their own demo repository. */
function genericDemoPulls(repo: string): PullRequest[] {
  const agoMinutes = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const url = (number: number) => `https://github.com/${repo}/pull/${number}`

  /** `DEMO_VIEWER` is the author, so `mine` matters only for drafts, waiting, needs action and ready. */
  const own = (number: number, title: string, over: Partial<PullRequest> = {}): PullRequest => ({
    number,
    title,
    url: url(number),
    repo,
    isDraft: false,
    author: DEMO_VIEWER,
    baseRefName: "main",
    headRefName: `feature/${number}`,
    updatedAt: agoMinutes(number),
    reviewDecision: null,
    mergeable: "MERGEABLE",
    checks: "success",
    reviewRequests: [],
    assignees: [],
    labels: [],
    ...over,
  })

  return [
    own(101, "Add ETag support to the feed poller", {
      author: "octocat",
      headRefName: "feat/etag-poller",
      reviewDecision: "REVIEW_REQUIRED",
      checks: "pending",
      reviewRequests: [{ kind: "User", name: DEMO_VIEWER }],
      labels: [{ name: "networking", color: "1d76db" }],
    }),
    own(102, "Cache feed icons on disk", {
      author: "octocat",
      headRefName: "feat/icon-cache",
      reviewDecision: "REVIEW_REQUIRED",
      reviewRequests: [{ kind: "Team", name: "core" }],
      labels: [{ name: "performance", color: "0e8a16" }],
    }),
    own(103, "WIP: migrate settings to DataStore", {
      isDraft: true,
      checks: "none",
      updatedAt: agoMinutes(45),
    }),
    own(104, "Refactor the feed parser", {
      checks: "pending",
      updatedAt: agoMinutes(120),
      labels: [{ name: "tech-debt", color: "d4c5f9" }],
    }),
    own(105, "Bump Kotlin to 2.1.0", {
      reviewDecision: "CHANGES_REQUESTED",
      updatedAt: agoMinutes(180),
    }),
    own(106, "Fix widget resize crash", {
      mergeable: "CONFLICTING",
      updatedAt: agoMinutes(240),
    }),
    own(107, "Release 1.10.0", {
      reviewDecision: "APPROVED",
      updatedAt: agoMinutes(300),
      labels: [{ name: "release", color: "fbca04" }],
    }),
    own(108, "Unrelated dependency bump", {
      author: "octocat",
      headRefName: "chore/deps",
      updatedAt: agoMinutes(10),
    }),
  ]
}

/**
 * Demo fixtures for one repository: real pull requests for the two Kubernetes repositories,
 * and the synthetic feed-widget set for any other demo repository a host may choose.
 */
export function demoPulls(repo: string): PullRequest[] {
  if (repo === DEMO_REPOS[0]) return kubernetesDemoPulls()
  if (repo === DEMO_REPOS[1]) return minikubeDemoPulls()
  return genericDemoPulls(repo)
}

/** A small Kotlin patch with real issues, so the generated review has something to find. */
export function demoDiff(): { patch: string; truncated: boolean } {
  return {
    truncated: false,
    patch: `diff --git a/app/src/main/java/dev/rsswidget/data/FeedRepository.kt b/app/src/main/java/dev/rsswidget/data/FeedRepository.kt
index 3f1c2a1..9b4d7e2 100644
--- a/app/src/main/java/dev/rsswidget/data/FeedRepository.kt
+++ b/app/src/main/java/dev/rsswidget/data/FeedRepository.kt
@@ -21,9 +21,25 @@ class FeedRepository(
     private val api: FeedApi,
     private val clock: Clock,
 ) {
-    suspend fun refresh(feed: Feed): List<Item> = api.items(feed.url)
+    private val cache = mutableMapOf<String, List<Item>>()
+
+    suspend fun refresh(feed: Feed): List<Item> {
+        cache[feed.id]?.let { return it }
+
+        val items = try {
+            api.items(feed.url)
+        } catch (error: Throwable) {
+            emptyList()
+        }
+
+        cache[feed.id] = items
+        return items
+    }
 
     fun isStale(feed: Feed, now: Instant = clock.instant()): Boolean =
         Duration.between(feed.fetchedAt, now) > feed.interval
+
+    fun invalidate(feed: Feed) {
+        cache.remove(feed.id)
+    }
 }
`,
  }
}

/**
 * The complete demo pull list, ready for a pane.
 *
 * With several repositories, each fixture goes to one of them by its number, so every section
 * stays populated and one section combines two repositories.
 */
export function demoResult(repoOrRepos: string | readonly string[]): PullsResult {
  const repos = typeof repoOrRepos === "string" ? [repoOrRepos] : [...repoOrRepos]
  const pulls = repos.flatMap((repo) => demoPulls(repo))

  return {
    repo: repos[0] ?? null,
    repos,
    viewer: DEMO_VIEWER,
    teams: DEMO_TEAMS,
    pulls,
    fetchedAt: Date.now(),
  }
}
