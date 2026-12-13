import { For, Show, createSignal, onCleanup } from "solid-js"
import {
  Command,
  MenuItem,
  Panel,
  Style,
  createKeyed,
  usePlugin,
  type MountedSession,
  type PanelProps,
  type PanelTab,
  type Plugin,
  type SetupContext,
} from "@opencode/plugin/gui"
import { GitHub } from "./contract"
import type { definition, ReviewItem } from "./definition"
import {
  ago,
  checkIcon,
  checkLabel,
  reviewDecision,
  sections,
  type PullRequest,
  type PullsResult,
  type Section,
} from "./github"
import { FindingCard } from "./finding"
import { recoverStaleReviews, reviewID, seedDemoReviews, startReview } from "./reviews"
import css from "./panel.css?inline"

type Ctx = SetupContext<typeof definition>

const MENU_ID = "github-prs"

const TIME_WINDOWS = [
  { key: "1d", label: "1D", days: 1 },
  { key: "1w", label: "1W", days: 7 },
  { key: "1m", label: "1M", days: 30 },
  { key: "3m", label: "3M", days: 90 },
  { key: "1y", label: "1Y", days: 365 },
] as const

type TimeWindow = (typeof TIME_WINDOWS)[number]["key"]

function withinWindow(pulls: readonly PullRequest[], window: TimeWindow): PullRequest[] {
  const days = TIME_WINDOWS.find((item) => item.key === window)?.days ?? 30
  const cutoff = Date.now() - days * 86_400_000

  return pulls.filter((pull) => {
    const at = Date.parse(pull.updatedAt)
    return !Number.isFinite(at) || at >= cutoff
  })
}

/** The core's host-neutral tone, in the CSS tones this panel uses. */
function decision(pull: PullRequest): { label: string; tone: string } | undefined {
  const value = reviewDecision(pull)
  if (!value) return undefined
  return { label: value.label, tone: value.tone === "neutral" ? "" : value.tone }
}

function reviewCounts(item: ReviewItem): string {
  const counts = { blocking: 0, major: 0, minor: 0 }
  for (const finding of item.findings ?? []) counts[finding.severity] += 1

  return [
    counts.blocking > 0 ? `${counts.blocking} blocking` : "",
    counts.major > 0 ? `${counts.major} major` : "",
    counts.minor > 0 ? `${counts.minor} minor` : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

function ReviewRow(props: {
  ctx: Ctx
  item: ReviewItem
  expanded: boolean
  toggle: () => void
  retry: () => void
  remove: () => void
}) {
  const ui = props.ctx.ui
  const busy = () => props.item.status === "queued" || props.item.status === "running"
  const findings = () => props.item.findings ?? []
  const counts = () => reviewCounts(props.item)
  const status = () =>
    busy()
      ? `Generating${props.item.model ? ` with ${props.item.model}` : ""}…`
      : `${props.item.status === "error" ? "Failed" : "Reviewed"} · ${ago(props.item.updatedAt)}`

  return (
    <div class="ogp-review">
      <div class="ogp-review-head">
        <button class="ogp-review-toggle" onClick={props.toggle} title={props.expanded ? "Collapse" : "Expand"}>
          <ui.Icon name={props.expanded ? "chevron-down" : "chevron-right"} />
        </button>
        <button class="ogp-review-title" onClick={() => props.ctx.system.openExternal(props.item.url)}>
          <span class="ogp-number">#{props.item.number}</span> {props.item.title}
        </button>
        <span class="ogp-spacer" />
        <ui.Tooltip value="Review again">
          <ui.IconButton icon="refresh" label="Review again" size="small" variant="ghost" busy={busy()} onClick={props.retry} />
        </ui.Tooltip>
        <ui.Tooltip value="Remove">
          <ui.IconButton icon="trash" label="Remove" size="small" variant="ghost" onClick={props.remove} />
        </ui.Tooltip>
      </div>

      <div class="ogp-review-sub">
        {status()}
        {counts() ? ` · ${counts()}` : ""}
      </div>

      <Show when={props.expanded}>
        <div class="ogp-review-body">
          <Show when={props.item.error}>
            {(error) => <div class="ogp-review-error">{error()}</div>}
          </Show>

          <Show when={busy() && !props.item.text}>
            <div class="ogp-loading">
              <ui.Loader size="normal" />
            </div>
          </Show>

          <Show
            when={findings().length > 0}
            fallback={
              <Show when={props.item.status === "done" && props.item.text}>
                {(text) => <ui.Markdown text={text()} />}
              </Show>
            }
          >
            <For each={findings()}>
              {(finding) => <FindingCard ctx={props.ctx} item={props.item} finding={finding} />}
            </For>
          </Show>
        </div>
      </Show>
    </div>
  )
}

function ReviewsView(props: {
  ctx: Ctx
  items: () => ReviewItem[]
  retry: (item: ReviewItem) => void
  remove: (item: ReviewItem) => void
}) {
  const ui = props.ctx.ui
  const [expanded, setExpanded] = createSignal<string | null>(null)

  return (
    <>
      <div class="ogp-bar">
        <span class="ogp-repo">
          <ui.Icon name="github" size="small" />
          <span class="ogp-repo-name">Reviews</span>
        </span>
        <span class="ogp-spacer" />
        <span class="ogp-count">{props.items().length}</span>
      </div>

      <div class="ogp-scroll">
        <Show
          when={props.items().length > 0}
          fallback={
            <div class="ogp-empty">
              No reviews yet.
              <br />
              Use <strong>Review</strong> on a pull request to generate one with the model selected in the prompt.
            </div>
          }
        >
          <For each={props.items()}>
            {(item) => (
              <ReviewRow
                ctx={props.ctx}
                item={item}
                expanded={expanded() === item.id}
                toggle={() => setExpanded((current) => (current === item.id ? null : item.id))}
                retry={() => props.retry(item)}
                remove={() => props.remove(item)}
              />
            )}
          </For>
        </Show>
      </div>
    </>
  )
}

function PullRow(props: {
  ctx: Ctx
  pull: PullRequest
  showRepo: boolean
  reviewing: boolean
  review: () => void
}) {
  const ui = props.ctx.ui
  const verdict = () => decision(props.pull)

  return (
    <div class="ogp-row">
      <span class="ogp-row-status">
        <ui.Icon name={checkIcon(props.pull.checks)} size="small" />
      </span>

      <div class="ogp-row-main">
        <button class="ogp-title" onClick={() => props.ctx.system.openExternal(props.pull.url)}>
          <span class="ogp-number">#{props.pull.number}</span> {props.pull.title}
        </button>

        <div class="ogp-meta">
          <Show when={props.showRepo && props.pull.repo}>
            <span>{props.pull.repo}</span>
          </Show>
          <span>{props.pull.author || "unknown"}</span>
          <span class="ogp-branch">
            {props.pull.headRefName} → {props.pull.baseRefName}
          </span>
          <span>{ago(Date.parse(props.pull.updatedAt))}</span>
        </div>

        <div class="ogp-badges">
          <Show when={props.pull.isDraft}>
            <span class="ogp-badge">Draft</span>
          </Show>

          <Show when={verdict()}>
            {(value) => (
              <span class="ogp-badge" data-tone={value().tone}>
                {value().label}
              </span>
            )}
          </Show>

          <Show when={props.pull.checks !== "none"}>
            <span
              class="ogp-badge"
              data-tone={
                props.pull.checks === "success" ? "success" : props.pull.checks === "failure" ? "danger" : "warning"
              }
            >
              <ui.Icon name={checkIcon(props.pull.checks)} size="small" />
              {checkLabel(props.pull.checks)}
            </span>
          </Show>

          <For each={props.pull.labels.slice(0, 4)}>
            {(label) => (
              <span class="ogp-badge">
                <Show when={label.color}>
                  <span class="ogp-dot" style={{ background: `#${label.color}` }} />
                </Show>
                {label.name}
              </span>
            )}
          </For>
        </div>
      </div>

      <div class="ogp-row-actions">
        <ui.Tooltip value="Open on GitHub">
          <ui.IconButton
            icon="square-arrow-top-right"
            label="Open on GitHub"
            size="small"
            variant="ghost"
            onClick={() => props.ctx.system.openExternal(props.pull.url)}
          />
        </ui.Tooltip>
        <ui.Button size="small" variant="neutral" icon="review" busy={props.reviewing} onClick={props.review}>
          {props.reviewing ? "Reviewing" : "Review"}
        </ui.Button>
      </div>
    </div>
  )
}

function PullsView(props: {
  ctx: Ctx
  result: () => PullsResult | undefined
  loading: () => boolean
  error: () => string | undefined
  refresh: () => void
  reviewing: (pull: PullRequest) => boolean
  review: (pull: PullRequest) => void
  selectedRepos: () => string[]
  availableRepos: () => string[]
  toggleRepo: (repo: string) => void
  updatedWithin: () => TimeWindow
  setUpdatedWithin: (window: TimeWindow) => void
}) {
  const ui = props.ctx.ui
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set())

  const allGroups = (): Section[] => {
    const result = props.result()
    return result ? sections(result.pulls, result.viewer, result.teams) : []
  }

  const groups = (): Section[] => {
    const result = props.result()
    if (!result) return []
    return sections(withinWindow(result.pulls, props.updatedWithin()), result.viewer, result.teams)
  }

  const checked = (repo: string) => {
    const selected = props.selectedRepos()
    if (selected.length > 0) return selected.includes(repo)
    return (props.result()?.repos ?? []).includes(repo)
  }

  const toggleSection = (key: string) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const allTotal = () => allGroups().reduce((sum, section) => sum + section.pulls.length, 0)
  const filteredTotal = () => groups().reduce((sum, section) => sum + section.pulls.length, 0)
  const windowLabel = () => TIME_WINDOWS.find((item) => item.key === props.updatedWithin())?.label ?? "1M"

  return (
    <>
      <div class="ogp-bar">
        <span class="ogp-repo">
          <ui.Icon name="github" size="small" />
          <span class="ogp-repo-name">Pull requests</span>
        </span>
        <span class="ogp-spacer" />
        <ui.Tooltip value="Refresh">
          <ui.IconButton icon="refresh" label="Refresh" size="small" variant="ghost" busy={props.loading()} onClick={props.refresh} />
        </ui.Tooltip>
      </div>

      <div class="ogp-filters">
        <div class="ogp-repo-picker">
          <For each={props.availableRepos()}>
            {(repo) => (
              <button
                class="ogp-repo-chip"
                data-checked={checked(repo) ? "true" : undefined}
                onClick={() => props.toggleRepo(repo)}
              >
                [{checked(repo) ? "x" : " "}] {repo}
              </button>
            )}
          </For>
        </div>
        <div class="ogp-time-filter">
          <span class="ogp-filter-label">Updated</span>
          <For each={TIME_WINDOWS}>
            {(window) => (
              <button
                class="ogp-filter-chip"
                data-active={props.updatedWithin() === window.key ? "true" : undefined}
                onClick={() => props.setUpdatedWithin(window.key)}
              >
                {window.key === props.updatedWithin() ? `• ${window.label}` : window.label}
              </button>
            )}
          </For>
        </div>
      </div>

      <div class="ogp-scroll">
        <Show when={props.error()}>
          {(error) => <div class="ogp-error">{error()}</div>}
        </Show>

        <Show when={!props.result() && props.loading()}>
          <div class="ogp-loading">
            <ui.Loader size="normal" />
          </div>
        </Show>

        <Show when={props.result() && !props.error() && groups().length === 0}>
          <div class="ogp-empty">
            <Show
              when={filteredTotal() === 0 && allTotal() > 0}
              fallback={
                <Show
                  when={props.result()?.pulls.length}
                  fallback={`No open pull requests in ${props.result()?.repo ?? "this repository"}.`}
                >
                  Nothing needs your attention in this repository.
                </Show>
              }
            >
              No pull requests updated in the last {windowLabel()}.
            </Show>
          </div>
        </Show>

        <For each={groups()}>
          {(section) => (
            <div class="ogp-section">
              <button class="ogp-section-head" onClick={() => toggleSection(section.key)}>
                <ui.Icon name={collapsed().has(section.key) ? "chevron-right" : "chevron-down"} size="small" />
                <span class="ogp-section-title">{section.title}</span>
                <span class="ogp-count">{section.pulls.length}</span>
              </button>

              <Show when={!collapsed().has(section.key)}>
                <For each={section.pulls}>
                  {(pull) => (
                    <PullRow
                      ctx={props.ctx}
                      pull={pull}
                      showRepo={(props.result()?.repos?.length ?? 0) > 1}
                      reviewing={props.reviewing(pull)}
                      review={() => props.review(pull)}
                    />
                  )}
                </For>
              </Show>
            </div>
          )}
        </For>
      </div>
    </>
  )
}

function configuredRepos(ctx: Ctx): string[] {
  const raw = ctx.options.repos
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,]+/) : []
  if (typeof ctx.options.repo === "string") list.push(ctx.options.repo)

  return [
    ...new Set(
      list
        .map((repo) => String(repo).trim())
        .filter((repo) => repo.includes("/")),
    ),
  ]
}

function PrsPanel(props: PanelProps) {
  const ctx = usePlugin<typeof definition>()
  const gh = ctx.main(GitHub)

  const [result, setResult] = createSignal<PullsResult>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [selectedRepos, setSelectedRepos] = createSignal<string[]>(configuredRepos(ctx))
  const [knownRepos, setKnownRepos] = createSignal<string[]>([])
  const [updatedWithin, setUpdatedWithin] = createSignal<TimeWindow>("1m")
  let refresh = () => {}
  let reloadWith = (_repos?: string[]) => {}

  const activeRepos = () => {
    if (selectedRepos().length > 0) return selectedRepos()
    return result()?.repos ?? []
  }

  const availableRepos = () => {
    const repos = new Set<string>([
      ...configuredRepos(ctx),
      ...selectedRepos(),
      ...knownRepos(),
      ...(result()?.repos ?? []),
    ])
    return [...repos].sort((left, right) => left.localeCompare(right))
  }

  const reviews = () => {
    const repos = new Set(activeRepos())
    const isDemo = ctx.options.demo === true

    return ctx.stores.reviews.value.items
      .filter((item) => {
        const matchesMode = isDemo ? item.demo === true : item.demo !== true
        return matchesMode && (repos.size === 0 || repos.has(item.repo))
      })
      .slice()
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  createKeyed(
    () => props.session.directory,
    (directory) => {
      let alive = true

      const load = async (force = false, repos = selectedRepos()) => {
        setLoading(true)
        try {
          const value = await gh.pulls(
            { directory, force, repos: repos.length > 0 ? repos : undefined },
            { signal: ctx.signal },
          )
          if (!alive) return

          setResult(value)
          setError(value.error)
        } catch (cause) {
          if (!alive) return
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          if (alive) setLoading(false)
        }
      }

      refresh = () => void load(true)
      reloadWith = (repos) => void load(true, repos)
      setResult(undefined)
      setError(undefined)
      setKnownRepos([])
      void load(true)

      void gh
        .repositories({ directory }, { signal: ctx.signal })
        .then((repos) => {
          if (alive) setKnownRepos([...repos])
        })
        .catch(() => {})

      const timer = setInterval(() => void load(), 60_000)
      onCleanup(() => {
        alive = false
        clearInterval(timer)
      })
    },
  )

  const toggleRepo = (repo: string) => {
    const base: string[] = selectedRepos().length > 0 ? selectedRepos() : [...(result()?.repos ?? [])]
    const next = base.includes(repo) ? base.filter((item) => item !== repo) : [...base, repo]

    if (next.length === 0) {
      ctx.toast.show({
        variant: "error",
        title: "Keep at least one repository",
        description: "Pick a repository to show pull requests from.",
        duration: 4000,
      })
      return
    }

    setSelectedRepos(next)
    reloadWith(next)
  }

  const reviewing = (pull: PullRequest) => {
    const repo = pull.repo ?? activeRepos()[0]
    if (!repo) return false

    return ctx.stores.reviews.value.items.some(
      (item) => item.id === reviewID(repo, pull.number) && (item.status === "queued" || item.status === "running"),
    )
  }

  const review = (pull: PullRequest) => {
    const repo = pull.repo ?? activeRepos()[0]

    if (!repo) {
      ctx.toast.show({ variant: "error", title: "No GitHub repository", description: "Open a session in a repository with a GitHub remote." })
      return
    }

    startReview(ctx, props.session, repo, pull)
  }

  const retry = (item: ReviewItem) => {
    startReview(ctx, props.session, item.repo, {
      number: item.number,
      title: item.title,
      url: item.url,
      headRefName: item.headRef,
      headRefOid: item.headOid,
    })
  }

  const remove = (item: ReviewItem) => {
    ctx.stores.reviews.update((draft) => {
      const index = draft.items.findIndex((entry) => entry.id === item.id)
      if (index >= 0) draft.items.splice(index, 1)
    })
  }

  return (
    <div class="ogp-root">
      <Show
        when={props.tab.id === "reviews"}
        fallback={
          <PullsView
            ctx={ctx}
            result={result}
            loading={loading}
            error={error}
            refresh={() => refresh()}
            reviewing={reviewing}
            review={review}
            selectedRepos={selectedRepos}
            availableRepos={availableRepos}
            toggleRepo={toggleRepo}
            updatedWithin={updatedWithin}
            setUpdatedWithin={setUpdatedWithin}
          />
        }
      >
        <ReviewsView
          ctx={ctx}
          items={reviews}
          retry={retry}
          remove={remove}
        />
      </Show>
    </div>
  )
}

const tabs: PanelTab[] = [
  { id: "pulls", title: "Pull Requests", pinned: true, closable: false },
  { id: "reviews", title: "Reviews", pinned: true, closable: false },
]

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  recoverStaleReviews(ctx)
  void seedDemoReviews(ctx)
  const staleTimer = setInterval(() => recoverStaleReviews(ctx), 60_000)
  onCleanup(() => clearInterval(staleTimer))

  ctx.add(Style, css)

  const open = () => {
    const session = ctx.sessions.current()
    if (!session) return

    ctx.layout.open(`${ctx.id}:pulls`, session, { tab: "select" })
  }

  ctx.add(MenuItem, (): MenuItem => {
    const session = ctx.sessions.current()
    const count = ctx.stores.reviews.value.items.length
    return {
      menu: "session.panel",
      id: MENU_ID,
      title: "Pull requests",
      description: count > 0 ? `${count} review${count === 1 ? "" : "s"}` : undefined,
      icon: "github",
      opened: !!session && ctx.layout.state(`${ctx.id}:pulls`, session) !== "closed",
      run: open,
    }
  })

  ctx.add(Command, () => ({
    id: "open",
    title: "Open pull requests",
    group: "GitHub",
    keywords: "pr prs review github inbox",
    enabled: !!ctx.sessions.current(),
    run: open,
  }))

  ctx.add(Panel, {
    id: "github-prs",
    region: "side",
    width: 520,
    list: () => tabs,
    render: (props) => <PrsPanel tab={props.tab} session={props.session} screen={props.screen} />,
  })
}
