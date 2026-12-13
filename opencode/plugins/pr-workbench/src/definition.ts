import { Schema } from "effect"
import { Plugin, Store } from "@opencode/plugin/gui"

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
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

export const ReviewsSchema = Schema.Struct({
  items: Schema.Array(ReviewSchema),
})

export type ReviewItem = (typeof ReviewSchema)["Type"]

/**
 * Declarations only. `gui.tsx` adds the `setup` and `main` implementations, so components can be typed from
 * `typeof definition` without importing the entry.
 */
export const definition = Plugin.define({
  stores: {
    reviews: Store.global(ReviewsSchema, { items: [] }),
  },
})
