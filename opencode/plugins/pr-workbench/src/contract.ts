import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

const ReviewRequestSchema = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
})

const LabelSchema = Schema.Struct({
  name: Schema.String,
  color: Schema.optional(Schema.String),
})

export const PullRequestSchema = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  repo: Schema.optional(Schema.String),
  isDraft: Schema.Boolean,
  author: Schema.String,
  baseRefName: Schema.String,
  headRefName: Schema.String,
  updatedAt: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  mergeable: Schema.String,
  checks: Schema.Literals(["success", "failure", "pending", "none"]),
  reviewRequests: Schema.Array(ReviewRequestSchema),
  assignees: Schema.Array(Schema.String),
  labels: Schema.Array(LabelSchema),
})

export const PullsResultSchema = Schema.Struct({
  repo: Schema.NullOr(Schema.String),
  repos: Schema.optional(Schema.Array(Schema.String)),
  viewer: Schema.String,
  teams: Schema.Array(Schema.String),
  pulls: Schema.Array(PullRequestSchema),
  error: Schema.optional(Schema.String),
  fetchedAt: Schema.Number,
})

/**
 * The Electron main process owns the GitHub CLI calls: `gh` auth, PATH, git remotes, and prompts all belong there.
 * Windows call these over the typed Ipc bridge.
 */
export const GitHub = Ipc.define({
  id: "opencode-pr-workbench.github",
  methods: {
    pulls: {
      input: Schema.Struct({
        directory: Schema.String,
        repo: Schema.optional(Schema.String),
        repos: Schema.optional(Schema.Array(Schema.String)),
        force: Schema.optional(Schema.Boolean),
      }),
      output: PullsResultSchema,
    },
    repositories: {
      input: Schema.Struct({
        directory: Schema.String,
      }),
      output: Schema.Array(Schema.String),
    },
    file: {
      input: Schema.Struct({
        repo: Schema.String,
        number: Schema.Number,
        ref: Schema.String,
        path: Schema.String,
      }),
      output: Schema.Struct({
        text: Schema.String,
      }),
    },
    diff: {
      input: Schema.Struct({
        repo: Schema.String,
        number: Schema.Number,
      }),
      output: Schema.Struct({
        patch: Schema.String,
        truncated: Schema.Boolean,
      }),
    },
  },
})
