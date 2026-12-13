# PR Workbench for OpenCode Desktop

A desktop side panel with the open pull requests of one or more repositories, grouped like the GitHub pulls inbox,
and a review bucket that generates findings with the model selected in the composer.

## Requirements

- The repository has a `github.com` remote named `origin` (or set the plugin's `repo` option).
- [`gh`](https://cli.github.com/) is installed and authenticated (`gh auth login`) with `repo` access. The plugin reads
  PRs with the CLI, so it never stores a token.
- An OpenCode Desktop window with a connected model selected in the prompt.

## Use

OpenCode Desktop loads GUI plugins from the global config, through its own sidecar server. Add the package's absolute
path to `~/.config/opencode/opencode.json` (this plugin is already wired up on this machine):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/home/mohsin/code/pr-workbench-plugin/opencode/plugins/pr-workbench"]
}
```

A repo-level `opencode.jsonc` loads only the plugin's server part, not its GUI, so it is not enough here.

Build the plugin once (and again after changing its source or syncing the shared core):

```bash
cd opencode/plugins/pr-workbench
npm install
npm run build
```

Then open **Pull requests** from the `+` menu of a session's side panel, or run **Open pull requests** in the command
palette. Use `npm run watch` while editing; each rebuild reloads the panel.

- **Pull Requests** groups open PRs into Needs your review, Needs your team's review, Your drafts, Waiting for review or
  checks, Needs action, and Ready to merge. Repository checkboxes above the sections combine several repos, **1D / 1W /
  1M / 3M / 1Y** filters narrow the list by last update (1M by default), and section headers collapse. Data refreshes
  every minute, on the refresh button, and when the session's directory changes.
- **Review** on any row adds the PR to the **Reviews** tab and asks the selected model for a review of the PR diff. The
  review is split into color-coded finding cards with a linked `file:line`, the comment, a `</>` hunk, ▲/▼ context rows,
  and a copy action. Findings are marked blocking, major, or minor. Reviews are kept in a global store, so they survive
  panel and app restarts; **Review again** regenerates one.

Reviews use `gh pr diff` for the patch (truncated when very large). The default review instructions live in
`src/github.ts` (`buildReviewPrompt`); change them there to match your team's review checklist.

The review runs through a throwaway, archived session created for the job. That route is the one free models are allowed
to use, and it takes the model selected in the prompt at the moment you click **Review**. The scratch session means the
review sees only the diff, not the conversation, and it is deleted when the review finishes. The row shows
`Generating with <provider>/<model>` while it runs.

## Shared core

`src/github.ts` and `src/demo-reviews.ts` are generated from `shared/github-prs/`. The pure PR logic lives there once:
types, `gh` row mapping, the six inbox sections, check and review-decision helpers, the review prompt, the Markdown/diff
parsers, the demo PR fixtures, and the demo review snapshots. Host-specific work stays here: the pane tree, `gh`/`git`
calls, the global store, timers, and model calls.

Edit the shared file, then refresh both generated copies:

```bash
node scripts/sync-github-prs-core.mjs          # write both copies
node scripts/sync-github-prs-core.mjs --check  # fail when a copy is stale
```

Run `--check` before committing or in CI; it exits non-zero with the stale paths.

## Testing with demo data

The panel only lists PRs that involve the signed-in account, so a repository with no such PRs shows an empty list. To
exercise the whole panel without touching GitHub, turn on demo mode:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/home/mohsin/code/pr-workbench-plugin/opencode/plugins/pr-workbench",
      "options": { "demo": true }
    }
  ]
}
```

Demo mode skips `git` and `gh` and combines real pull requests from `kubernetes/kubernetes` and
`kubernetes/minikube`, filling every section, including one hidden PR. The Reviews tab starts with pre-generated reviews
for those PRs, including finding cards, real hunks, and bundled source windows for context. Remove `options` (or set
`"demo": false`) to read real pull requests again.

## Notes

- The panel follows the GitHub inbox heuristic: a PR is assigned to at most one section, and "Needs your team's review"
  stays empty until the authenticated account belongs to a team.
- The repository is detected with `git -C <session directory> remote get-url origin`. To pin repositories, add
  `options` to the global config entry:
  `{ "package": "/home/mohsin/code/pr-workbench-plugin/opencode/plugins/pr-workbench", "options": { "repos": "owner/one,owner/two" } }`.
  The singular `repo` option still works for one repository.
- The plugin has a no-op server part because OpenCode Desktop only loads the GUI of an active config plugin.
- `@opencode/plugin` is pinned to the desktop app's SDK version (2.5.1). Update it when the app updates.
