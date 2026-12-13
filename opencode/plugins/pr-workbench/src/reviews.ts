import type { MountedSession, SetupContext } from "@opencode/plugin/gui"
import { GitHub } from "./contract"
import type { definition } from "./definition"
import { buildReviewPrompt } from "./github"

type Ctx = SetupContext<typeof definition>

export interface ComposerModel {
  providerID: string
  modelID: string
  variant?: string
}

export interface ReviewTarget {
  number: number
  title: string
  url: string
}

export function reviewID(repo: string, number: number): string {
  return `${repo}#${number}`
}

const HEARTBEAT_MS = 10_000
const STALE_MS = 2 * 60_000

function fail(ctx: Ctx, id: string, error: unknown) {
  const text = error instanceof Error ? error.message : String(error)

  ctx.stores.reviews.update((draft) => {
    const item = draft.items.find((entry) => entry.id === id)
    if (!item) return

    item.status = "error"
    item.error = text
    item.updatedAt = Date.now()
  })

  if (!ctx.signal.aborted) {
    ctx.toast.show({ variant: "error", title: "Review failed", description: text, duration: 8000 })
  }
}

async function generate(
  ctx: Ctx,
  session: MountedSession,
  repo: string,
  pull: ReviewTarget,
  id: string,
  model: ComposerModel | undefined,
) {
  try {
    const diff = await ctx.main(GitHub).diff({ repo, number: pull.number }, { signal: ctx.signal })

    ctx.stores.reviews.update((draft) => {
      const item = draft.items.find((entry) => entry.id === id)
      if (!item) return

      item.status = "running"
      item.updatedAt = Date.now()
    })

    // Persisted reviews outlive the window that generated them, so a heartbeat tells a live generation apart from one
    // that a restarted app left behind. `recoverStaleReviews` turns the latter into an error the user can retry.
    const beat = setInterval(() => {
      ctx.stores.reviews.update((draft) => {
        const item = draft.items.find((entry) => entry.id === id)
        if (!item || item.status !== "running") return

        item.updatedAt = Date.now()
      })
    }, HEARTBEAT_MS)

    try {
      const prompt = buildReviewPrompt({ repo, pull, patch: diff.patch, truncated: diff.truncated })
      // `session.generate` is the route that free models are allowed to use, and it also takes the exact model selected
      // in the prompt. It reads the session context, so run it in a throwaway archived session: the review sees only
      // the diff, not the conversation, and nothing appears in the sidebar.
      const client = session.server.client
      const scratch = await client.session.create(
        {
          title: "GitHub PR review",
          model: model
            ? { providerID: model.providerID, id: model.modelID, variant: model.variant }
            : undefined,
          location: { directory: session.location?.directory ?? session.directory },
          metadata: { "opencode-pr-workbench": "review" },
        },
        { signal: ctx.signal },
      )

      let text: string

      try {
        await client.session.update({ sessionID: scratch.id, archived: true }, { signal: ctx.signal })
        const result = await client.session.generate(
          { sessionID: scratch.id, prompt },
          { signal: ctx.signal },
        )
        text = result.text
      } finally {
        await client.session.remove({ sessionID: scratch.id }).catch(() => {})
      }

      ctx.stores.reviews.update((draft) => {
        const item = draft.items.find((entry) => entry.id === id)
        if (!item) return

        item.status = "done"
        item.text = text
        item.error = undefined
        item.updatedAt = Date.now()
      })

      if (!ctx.signal.aborted) {
        ctx.toast.show({
          variant: "success",
          title: `Review ready for #${pull.number}`,
          actions: [
            {
              label: "Show reviews",
              run: () => ctx.layout.open(`${ctx.id}:reviews`, session, { tab: "select" }),
            },
          ],
        })
      }
    } finally {
      clearInterval(beat)
    }
  } catch (error) {
    fail(ctx, id, error)
  }
}

/** Adds the PR to the review bucket and generates a review with the session's selected model. */
export function startReview(ctx: Ctx, session: MountedSession, repo: string, pull: ReviewTarget): void {
  const model = ctx.screen.current()?.composer.model()

  const id = reviewID(repo, pull.number)
  const existing = ctx.stores.reviews.value.items.find((entry) => entry.id === id)

  if (existing && (existing.status === "queued" || existing.status === "running")) return

  const now = Date.now()

  ctx.stores.reviews.update((draft) => {
    const item = draft.items.find((entry) => entry.id === id)

    if (item) {
      item.status = "queued"
      item.title = pull.title
      item.url = pull.url
      item.text = undefined
      item.error = undefined
      item.model = model ? `${model.providerID}/${model.modelID}` : undefined
      item.updatedAt = now
      return
    }

    draft.items.unshift({
      id,
      repo,
      number: pull.number,
      title: pull.title,
      url: pull.url,
      status: "queued",
      model: model ? `${model.providerID}/${model.modelID}` : undefined,
      createdAt: now,
      updatedAt: now,
    })
  })

  void generate(ctx, session, repo, pull, id, model)
}

/** Marks reviews left running by a window that went away as failed, so they can be retried. */
export function recoverStaleReviews(ctx: Ctx): void {
  const now = Date.now()

  ctx.stores.reviews.update((draft) => {
    for (const item of draft.items) {
      if (item.status !== "queued" && item.status !== "running") continue
      if (now - item.updatedAt < STALE_MS) continue

      item.status = "error"
      item.error = "Interrupted before it finished. Retry the review."
      item.updatedAt = now
    }
  })
}
