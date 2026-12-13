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
import { recoverStaleReviews, reviewID, startReview } from "./reviews"
import css from "./panel.css?inline"

type Ctx = SetupContext<typeof definition>

const MENU_ID = "github-prs"

/** The core's host-neutral tone, in the CSS tones this panel uses. */
function decision(pull: PullRequest): { label: string; tone: string } | undefined {
  const value = reviewDecision(pull)
  if (!value) return undefined
  return { label: value.label, tone: value.tone === "neutral" ? "" : value.tone }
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

  return (
    <div class="ogp-review">
      <button class="ogp-review-head" onClick={props.toggle}>
        <Show when={busy()} fallback={<ui.Icon name={props.item.status === "error" ? "circle-x" : "circle-check"} />}>
          <ui.Loader size="small" />
        </Show>
        <span class="ogp-review-heading">
          <div class="ogp-review-title">
            <span class="ogp-number">#{props.item.number}</span> {props.item.title}
          </div>
          <div class="ogp-review-sub">
            <Show when={busy()} fallback={`${props.item.status === "error" ? "Failed" : "Reviewed"} · ${ago(props.item.updatedAt)}`}>
              Generating{props.item.model ? ` with ${props.item.model}` : ""}…
            </Show>
          </div>
        </span>
        <ui.Icon name={props.expanded ? "chevron-down" : "chevron-right"} />
      </button>

      <Show when={props.expanded}>
        <div class="ogp-review-body">
          <Show when={props.item.status === "done" && props.item.text}>
            {(text) => <ui.Markdown text={text()} />}
          </Show>

          <Show when={props.item.error}>
            {(error) => <div class="ogp-review-error">{error()}</div>}
          </Show>

          <Show when={busy() && !props.item.text}>
            <div class="ogp-loading">
              <ui.Loader size="normal" />
            </div>
          </Show>

          <div class="ogp-review-actions">
            <ui.Button size="small" variant="neutral" icon="square-arrow-top-right" onClick={() => props.ctx.system.openExternal(props.item.url)}>
              Open PR
            </ui.Button>
            <Show when={props.item.status === "done" && props.item.text}>
              <ui.Button size="small" variant="ghost" icon="copy" onClick={() => void props.ctx.system.copy(props.item.text ?? "")}>
                Copy
              </ui.Button>
            </Show>
            <ui.Button size="small" variant="ghost" icon="refresh" onClick={props.retry} busy={busy()}>
              Review again
            </ui.Button>
            <ui.Button size="small" variant="ghost" icon="trash" onClick={props.remove}>
              Remove
            </ui.Button>
          </div>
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
}) {
  const ui = props.ctx.ui

  const groups = (): Section[] => {
    const result = props.result()
    return result ? sections(result.pulls, result.viewer, result.teams) : []
  }

  return (
    <>
      <div class="ogp-bar">
        <span class="ogp-repo">
          <ui.Icon name="github" size="small" />
          <span class="ogp-repo-name">{props.result()?.repo ?? "Pull requests"}</span>
        </span>
        <span class="ogp-spacer" />
        <ui.Tooltip value="Refresh">
          <ui.IconButton icon="refresh" label="Refresh" size="small" variant="ghost" busy={props.loading()} onClick={props.refresh} />
        </ui.Tooltip>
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
              when={props.result()?.pulls.length}
              fallback={`No open pull requests in ${props.result()?.repo ?? "this repository"}.`}
            >
              Nothing needs your attention in this repository.
            </Show>
          </div>
        </Show>

        <For each={groups()}>
          {(section) => (
            <div class="ogp-section">
              <div class="ogp-section-head">
                <span class="ogp-section-title">{section.title}</span>
                <span class="ogp-count">{section.pulls.length}</span>
              </div>

              <For each={section.pulls}>
                {(pull) => (
                  <PullRow
                    ctx={props.ctx}
                    pull={pull}
                    reviewing={props.reviewing(pull)}
                    review={() => props.review(pull)}
                  />
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    </>
  )
}

function PrsPanel(props: PanelProps) {
  const ctx = usePlugin<typeof definition>()
  const gh = ctx.main(GitHub)

  const [result, setResult] = createSignal<PullsResult>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let refresh = () => {}

  const repo = () => {
    const loaded = result()?.repo
    if (loaded) return loaded
    return typeof ctx.options.repo === "string" ? ctx.options.repo : undefined
  }

  const reviews = () => {
    const current = repo()
    if (!current) return []

    return ctx.stores.reviews.value.items
      .filter((item) => item.repo === current)
      .slice()
      .sort((left, right) => right.updatedAt - left.updatedAt)
  }

  createKeyed(
    () => props.session.directory,
    (directory) => {
      let alive = true

      const load = async (force = false) => {
        setLoading(true)
        try {
          const value = await gh.pulls({ directory, force }, { signal: ctx.signal })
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
      setResult(undefined)
      setError(undefined)
      void load(true)

      const timer = setInterval(() => void load(), 60_000)
      onCleanup(() => {
        alive = false
        clearInterval(timer)
      })
    },
  )

  const reviewing = (pull: PullRequest) => {
    const current = repo()
    if (!current) return false

    return ctx.stores.reviews.value.items.some(
      (item) => item.id === reviewID(current, pull.number) && (item.status === "queued" || item.status === "running"),
    )
  }

  const review = (pull: PullRequest) => {
    const current = repo()

    if (!current) {
      ctx.toast.show({ variant: "error", title: "No GitHub repository", description: "Open a session in a repository with a GitHub remote." })
      return
    }

    startReview(ctx, props.session, current, pull)
  }

  const retry = (item: ReviewItem) => {
    startReview(ctx, props.session, item.repo, { number: item.number, title: item.title, url: item.url })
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
