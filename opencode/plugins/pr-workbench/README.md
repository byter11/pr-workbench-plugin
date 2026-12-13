# PR Workbench for OpenCode Desktop

A desktop side panel with the open pull requests of the session's repository, grouped like the GitHub pulls inbox, and
a review bucket that generates a review with the model selected in the composer.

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
  checks, Needs action, and Ready to merge. Data refreshes every minute, on the refresh button, and when the session's
  directory changes.
- **Review** on any row adds the PR to the **Reviews** tab and asks the selected model for a review of the PR diff.
  Findings are marked blocking, major, or minor. Reviews are kept in a global store, so they survive panel and app
  restarts; **Review again** regenerates one.

Reviews use `gh pr diff` for the patch (truncated when very large). The default review instructions live in
`src/github.ts` (`buildReviewPrompt`); change them there to match your team's review checklist.

The review runs through a throwaway, archived session created for the job. That route is the one free models are allowed
to use, and it takes the model selected in the prompt at the moment you click **Review**. The scratch session means the
review sees only the diff, not the conversation, and it is deleted when the review finishes. The row shows
`Generating with <provider>/<model>` while it runs.

## Shared core

`hooks/github.ts` is generated from [`shared/github-prs/core.ts`](../../../shared/github-prs/core.ts), the same file
the OpenCode plugin in `opencode/plugins/pr-workbench` loads as `src/github.ts`. The pure PR logic lives there once:
types, `gh` row mapping, the six inbox sections, check and review-decision helpers, the review prompt, and the demo
fixtures. Host-specific work stays here: the pane tree, `gh`/`git` calls, `$.store`, timers, and model calls.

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

Demo mode skips `git` and `gh` and returns a fixed set of PRs that fills every section, including a hidden PR that does
not involve you, plus a sample Kotlin diff for the review flow. Remove `options` (or set `"demo": false`) to read real
pull requests again. Demo reviews are stored under `byter11/rss-widget-demo`, so they disappear from the panel when you
switch back.

## Notes

- The panel follows the GitHub inbox heuristic: a PR is assigned to at most one section, and "Needs your team's review"
  stays empty until the authenticated account belongs to a team.
- The repository is detected with `git -C <session directory> remote get-url origin`. To pin one repository, add
  `options` to the global config entry:
  `{ "package": "/home/mohsin/code/pr-workbench-plugin/opencode/plugins/pr-workbench", "options": { "repo": "owner/name" } }`.
- The plugin has a no-op server part because OpenCode Desktop only loads the GUI of an active config plugin.
- `@opencode/plugin` is pinned to the desktop app's SDK version (2.5.1). Update it when the app updates.
