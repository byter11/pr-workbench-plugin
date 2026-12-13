import { expect, mock, test } from "claude-code/testing"

import {
  DEMO_REPOS,
  DEMO_TEAMS,
  DEMO_VIEWER,
  demoPulls,
  demoResult,
  mapPull,
  nwoFromRemote,
  parseReview,
  sections,
} from "../hooks/github"

const DEMO_REPO = "kubernetes/kubernetes"
const REVIEW_KEY = "kubernetes-kubernetes-144916"

/** What Claude Code passes to a ui.render hook for this pane, apart from the app. */
const PANE = {
  plugin: "pr-workbench",
  component: "Pane",
  requestId: "github-prs",
  viewport: { columns: 140, rows: 40 },
  props: {
    title: "Pull Requests",
    isFocused: true,
    bodyColumns: 64,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 32 },
    view: {},
  },
} as const

test("the demo fixtures fill every inbox section", () => {
  const groups = sections(demoResult([...DEMO_REPOS]).pulls, DEMO_VIEWER, DEMO_TEAMS)
  const numbers = (key: string) =>
    groups.find((section) => section.key === key)?.pulls.map((pull) => pull.number).sort((a, b) => a - b)

  expect(groups.map((section) => section.key)).toEqual([
    "needsReview",
    "teamReview",
    "drafts",
    "waiting",
    "needsAction",
    "ready",
  ])
  expect(numbers("needsReview")).toEqual([144916])
  expect(numbers("teamReview")).toEqual([24254])
  expect(numbers("drafts")).toEqual([24249])
  expect(numbers("waiting")).toEqual([144915])
  expect(new Set(numbers("needsAction"))).toEqual(new Set([144914, 24253]))
  expect(numbers("ready")).toEqual([24251])
  expect(groups.flatMap((section) => section.pulls)).toHaveLength(7)
})

test("the demo uses real Kubernetes pull requests", () => {
  const demo = demoResult(["kubernetes/kubernetes", "kubernetes/minikube"])
  const pull = demo.pulls.find((candidate) => candidate.number === 144916)

  expect(pull?.repo).toBe("kubernetes/kubernetes")
  expect(pull?.url).toBe("https://github.com/kubernetes/kubernetes/pull/144916")
  expect(pull?.title).toContain("listType ratcheting")
  expect(demo.pulls.some((candidate) => candidate.repo === "kubernetes/minikube")).toBe(true)
})

test("a gh row keeps its checks, reviews, and labels", () => {
  const pull = mapPull({
    number: 42,
    title: "Fix the widget",
    url: "https://github.com/kubernetes/kubernetes/pull/42",
    isDraft: false,
    author: { login: "octocat" },
    baseRefName: "main",
    headRefName: "fix/widget",
    updatedAt: "2026-12-13T00:00:00Z",
    reviewDecision: "REVIEW_REQUIRED",
    mergeable: "MERGEABLE",
    statusCheckRollup: [{ status: "IN_PROGRESS", conclusion: null }],
    reviewRequests: [{ __typename: "User", login: "byter11" }],
    assignees: [{ login: "byter11" }],
    labels: [{ name: "bug", color: "d73a4a" }],
  }, DEMO_REPO)

  expect(pull.repo).toBe(DEMO_REPO)
  expect(pull.checks).toBe("pending")
  expect(pull.reviewRequests).toEqual([{ kind: "User", name: "byter11" }])
  expect(pull.assignees).toEqual(["byter11"])
  expect(pull.labels).toEqual([{ name: "bug", color: "d73a4a" }])
})

test("a review splits into findings and carries their hunks", () => {
  const patch = [
    "diff --git a/app/main.go b/app/main.go",
    "--- a/app/main.go",
    "+++ b/app/main.go",
    "@@ -10,3 +10,6 @@",
    " func main() {",
    "+  cache := map[string]string{}",
    "+  defer cache.clear()",
    "+  run(cache)",
    " }",
  ].join("\n")
  const reply = [
    "## Summary",
    "",
    "The cache is good.",
    "",
    "```findings",
    JSON.stringify({
      findings: [
        {
          severity: "blocking",
          file: "app/main.go",
          line: 12,
          title: "Errors are swallowed",
          body: "Any failure becomes an empty list.",
        },
      ],
    }),
    "```",
  ].join("\n")

  const review = parseReview(reply, patch)

  expect(review.markdown).toBe("## Summary\n\nThe cache is good.")
  expect(review.findings).toHaveLength(1)
  expect(review.findings[0]?.severity).toBe("blocking")
  expect(review.findings[0]?.line).toBe(12)
  expect(review.findings[0]?.hunk?.newStart).toBe(10)
  expect(review.findings[0]?.hunk?.lines.some((line) => line.kind === "add" && line.newLine === 12)).toBe(true)
})

test("pulls from several repositories combine into one inbox", () => {
  const pulls = [...demoPulls(DEMO_REPOS[0]), ...demoPulls(DEMO_REPOS[1])]
  const groups = sections(pulls, DEMO_VIEWER, DEMO_TEAMS)
  const all = groups.flatMap((section) => section.pulls)

  expect(all).toHaveLength(7)
  expect(new Set(all.map((pull) => pull.repo))).toEqual(new Set(DEMO_REPOS))
  expect(groups.find((section) => section.key === "needsReview")?.pulls).toHaveLength(1)
})

test("a GitHub remote becomes owner/repo", () => {
  expect(nwoFromRemote("https://github.com/kubernetes/kubernetes.git")).toBe("kubernetes/kubernetes")
  expect(nwoFromRemote("git@github.com:kubernetes/kubernetes.git")).toBe("kubernetes/kubernetes")
  expect(nwoFromRemote("https://gitlab.com/kubernetes/kubernetes")).toBeNull()
})

test("the pane draws the inbox and its seeded reviews", async ($, on) => {
  const clock = mock.clock(on)
  const saved = new Map<string, unknown>()
  let copied = ""

  on("store.get", ($, e) => ({ value: saved.get(e.key) }))
  on("store.set", ($, e) => {
    saved.set(e.key, e.value)
    return { value: undefined }
  })
  on("session.start", () => ({ cwd: "/work" }))
  on("command.register", () => ({
    value: { command: "prs", dispose: async () => {} },
  }))
  on("ui.open", () => ({ value: { isPlaced: true } }))
  on("ui.toast", () => ({ value: undefined }))
  on("ui.log", () => ({ value: undefined }))
  on("ui.copy", ($, e) => {
    copied = String(e.text ?? "")
    return { value: { isCopied: true } }
  })
  await $.session.start({ surface: "desktop", isInteractive: true, cwd: "/work" })
  await $.command.run({
    command: "prs",
    args: "",
    origin: { kind: "composer" },
    presentation: { isFullscreen: true, columns: 140 },
  })

  for (const surface of ["desktop", "terminal"] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: "tab-pulls" })
    expect(await ui.find({ key: "section-needsReview" })).toBeDefined()
    expect(await ui.find({ key: "repo-kubernetes-kubernetes" })).toBeDefined()
    expect(await ui.find({ key: "repo-kubernetes-minikube" })).toBeDefined()
    expect(await ui.find({ key: `review-${REVIEW_KEY}` })).toBeDefined()

    // 1M is the default; a 20-day-old demo PR is in range, but not within 1D.
    expect(await ui.find({ key: "updated-1m" })).toBeDefined()
    expect(await ui.find({ key: "section-ready" })).toBeDefined()
    await ui.press({ key: "updated-1d" })
    expect(await ui.find({ key: "section-ready" })).toBeUndefined()
    await ui.press({ key: "updated-1m" })
    expect(await ui.find({ key: "section-ready" })).toBeDefined()

    await ui.press({ key: "section-needsReview" })
    expect(await ui.find({ key: `review-${REVIEW_KEY}` })).toBeUndefined()
    await ui.press({ key: "section-needsReview" })
    expect(await ui.find({ key: `review-${REVIEW_KEY}` })).toBeDefined()

    const items = saved.get("reviews") as Array<Record<string, unknown>>
    expect(items.length).toBeGreaterThanOrEqual(7)
    expect(items.every((item) => item.status === "done")).toBe(true)

    await ui.press({ key: "tab-reviews" })
    expect(await ui.find({ key: `review-title-${REVIEW_KEY}` })).toBeDefined()
    expect(await ui.find({ key: `retry-${REVIEW_KEY}` })).toBeDefined()
    expect(await ui.find({ key: `remove-${REVIEW_KEY}` })).toBeDefined()

    // The seeded review is collapsed until opened.
    await ui.press({ key: `review-toggle-${REVIEW_KEY}` })
    expect(
      await ui.find({ type: "Text", text: /schemaLocation uses string manipulation/ }),
    ).toBeDefined()
    const file = await ui.find({ key: `finding-file-${REVIEW_KEY}-0` })
    const fileLink = (file as any)?.children?.[0]
    expect(fileLink?.props?.href).toMatch(
      /\/pull\/144916\/files#diff-[0-9a-f]{64}R87$/,
    )
    const card = await ui.find({ key: `finding-${REVIEW_KEY}-0` })
    expect((card?.props as any).borderStyle).toBeUndefined()

    await ui.press({ key: `hunk-${REVIEW_KEY}-0` })
    const marked = await ui.find({ type: "Text", text: /strings\.IndexByte/ })
    expect(marked).toBeDefined()
    expect((marked?.props as any).backgroundColor).toBe("diffAddedDimmed")
    expect(await ui.find({ type: "Text", text: /^@@/ })).toBeUndefined()
    // The bundled source windows bring the context rows back.
    expect(await ui.find({ key: `ctx-up-${REVIEW_KEY}-0` })).toBeDefined()
    await ui.press({ key: `hunk-${REVIEW_KEY}-1` })
    await ui.press({ key: `ctx-up-${REVIEW_KEY}-1` })
    expect(await ui.find({ type: "Text", text: /│/ })).toBeDefined()
    await ui.press({ key: `hunk-${REVIEW_KEY}-1` })

    await ui.press({ key: `copy-hunk-${REVIEW_KEY}-0` })
    expect(copied).toContain("schemaLocation uses string manipulation")
    expect(copied).toContain("validation.go")
    expect(copied).not.toContain("@@")

    await ui.press({ key: `hunk-${REVIEW_KEY}-0` })
    // Put the module state back for the second app.
    await ui.press({ key: `review-toggle-${REVIEW_KEY}` })
    await ui.press({ key: "tab-pulls" })

    // Demo repositories can be unchecked and checked again.
    await ui.press({ key: "repo-kubernetes-kubernetes" })
    await ui.press({ key: "tab-reviews" })
    await ui.press({ key: "tab-pulls" })
    expect(await ui.find({ key: `review-${REVIEW_KEY}` })).toBeUndefined()
    await ui.press({ key: "repo-kubernetes-kubernetes" })
    await ui.press({ key: "tab-reviews" })
    await ui.press({ key: "tab-pulls" })
    expect(await ui.find({ key: `review-${REVIEW_KEY}` })).toBeDefined()

    await ui.unmount()
  }
})

test("live pulls from two repositories combine and list in Repos", { options: { demo: false, repos: "a/b,c/d" } }, async ($, on) => {
  const clock = mock.clock(on)
  const saved = new Map<string, unknown>()

  const row = (repo: string, number: number, over: Record<string, any> = {}) => ({
    number,
    title: `Pull ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    isDraft: false,
    author: { login: "testuser" },
    baseRefName: "main",
    headRefName: `feature/${number}`,
    headRefOid: "abc123",
    updatedAt: "2026-12-13T00:00:00Z",
    reviewDecision: null,
    mergeable: "MERGEABLE",
    statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    reviewRequests: [],
    assignees: [],
    labels: [],
    ...over,
  })

  on("store.get", ($, e) => ({ value: saved.get(e.key) }))
  on("store.set", ($, e) => {
    saved.set(e.key, e.value)
    return { value: undefined }
  })
  on("session.start", () => ({ cwd: "/work" }))
  on("command.register", () => ({ value: { command: "prs", dispose: async () => {} } }))
  on("ui.open", () => ({ value: { isPlaced: true } }))
  on("ui.toast", () => ({ value: undefined }))
  on("ui.log", () => ({ value: undefined }))
  on("session.model", () => ({ value: "claude-test" }))

  on("process.run", ($, e) => {
    const argv = e.argv as string[]
    const ok = (stdout: string) => ({
      value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false },
    })

    if (argv[0] === "gh" && argv[1] === "api" && argv[2] === "user") return ok("testuser\n")
    if (argv[0] === "gh" && argv[1] === "api" && argv[2] === "user/teams") return ok("core\n")
    if (argv[0] === "gh" && argv[1] === "repo") return ok("a/b\nc/d\n")

    if (argv[0] === "gh" && argv[1] === "pr" && argv[2] === "list") {
      const repo = argv[argv.indexOf("-R") + 1]
      const rows =
        repo === "a/b"
          ? [row("a/b", 1, { reviewDecision: "REVIEW_REQUIRED", reviewRequests: [{ __typename: "User", login: "testuser" }] })]
          : [row("c/d", 2, { reviewDecision: "APPROVED" })]
      return ok(JSON.stringify(rows))
    }

    return {
      value: {
        exitCode: 1,
        stdout: "",
        stderr: `unexpected ${argv.join(" ")}`,
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  await $.session.start({ surface: "desktop", isInteractive: true, cwd: "/work" })
  await $.command.run({
    command: "prs",
    args: "",
    origin: { kind: "composer" },
    presentation: { isFullscreen: true, columns: 140 },
  })
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" })
  await ui.press({ key: "tab-pulls" })
  expect(await ui.find({ key: "review-a-b-1" })).toBeDefined()
  expect(await ui.find({ key: "review-c-d-2" })).toBeDefined()

  expect(await ui.find({ key: "repo-a-b" })).toBeDefined()
  expect(await ui.find({ key: "repo-c-d" })).toBeDefined()

  await ui.unmount()
})
