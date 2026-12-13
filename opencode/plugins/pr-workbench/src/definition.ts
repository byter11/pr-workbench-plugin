import { Schema } from "effect"
import { Plugin, Store } from "@opencode/plugin/gui"

const DiffLineSchema = Schema.Struct({
  kind: Schema.Literals(["context", "add", "del", "meta"]),
  text: Schema.String,
  oldLine: Schema.optional(Schema.Number),
  newLine: Schema.optional(Schema.Number),
})

const DiffHunkSchema = Schema.Struct({
  file: Schema.String,
  header: Schema.String,
  oldStart: Schema.Number,
  oldCount: Schema.Number,
  newStart: Schema.Number,
  newCount: Schema.Number,
  lines: Schema.Array(DiffLineSchema),
})

const FindingSchema = Schema.Struct({
  severity: Schema.Literals(["blocking", "major", "minor"]),
  file: Schema.String,
  line: Schema.optional(Schema.Number),
  title: Schema.String,
  body: Schema.String,
  hunk: Schema.optional(DiffHunkSchema),
  url: Schema.optional(Schema.String),
})

export const ReviewSchema = Schema.Struct({
  id: Schema.String,
  repo: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  status: Schema.Literals(["queued", "running", "done", "error"]),
  text: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  headRef: Schema.optional(Schema.String),
  headOid: Schema.optional(Schema.String),
  demo: Schema.optional(Schema.Boolean),
  findings: Schema.optional(Schema.Array(FindingSchema)),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

export const ReviewsSchema = Schema.Struct({
  items: Schema.Array(ReviewSchema),
  seeded: Schema.optional(Schema.Boolean),
})

export type ReviewItem = (typeof ReviewSchema)["Type"]

/**
 * Declarations only. `gui.tsx` adds the `setup` and `main` implementations, so components can be typed from
 * `typeof definition` without importing the entry.
 */
export const definition = Plugin.define({
  stores: {
    reviews: Store.global(ReviewsSchema, { items: [], seeded: false }),
  },
})
