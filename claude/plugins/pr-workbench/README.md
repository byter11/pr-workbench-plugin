# PR Workbench for the Claude Desktop Code tab

A side panel with one or more repositories' open pull requests, combined into the GitHub pulls inbox, and a
review bucket that generates a review with the session's selected model.

This is the Claude Code mod port of the OpenCode desktop plugin in
[`opencode/plugins/pr-workbench`](../../../opencode/plugins/pr-workbench). It starts in demo mode, so the pane can be
opened and tested before the GitHub CLI or a live repository is involved.

## What it shows

- **Pull Requests** — `Needs your review`, `Needs your team's review`, `Your drafts`, `Waiting for review or
  checks`, `Needs action`, and `Ready to merge`, combined across the repositories checked directly above the
  sections. Each section header collapses its rows when clicked.
- **Reviews** — every PR picked with **Review**, with a clickable PR title and `↻` re-review and `🗑` remove icons
  on the title row, then one color-coded card per finding. Each card shows `blocking` (red), `major` (yellow), or
  `minor` (blue), a linked `file:line` that opens the line in the PR's **Files changed** view, the comment, an inline `</>` hunk that opens on a window centered on the comment, plain text over subtle green/red
  backgrounds for added and removed lines, GitHub-style **▲** / **▼** gutter rows that add ten lines at a time, and
  a `⧉` button that copies the card's heading, title, comment, and visible hunk.

Each PR row links to GitHub, shows its checks, review decision, draft state, labels, author, branch, and age, and
has a **Review** button. A review is generated from the PR diff with `$.model.complete` using the model the session
has selected in `/model`.

Reviews are saved in the plugin's `$.store`, so they survive restarts. A heartbeat keeps a running review fresh,
and a review left behind by a closed app is marked as interrupted so it can be retried.

## Requirements

- Claude Code v2.1.299 or later, in the Claude Desktop Code tab or a terminal.
- A model selected in the session.
- For live PRs: [`gh`](https://cli.github.com/) is installed and authenticated with `gh auth login`, and either the
  session has a `github.com` origin remote or `repo` / `repos` names the repositories. Context expansion reads the
  file at the PR head through `gh api`, so the token needs repository content access.
- No token is stored by the plugin; it reads PRs through the GitHub CLI.

## Install

The marketplace lives at the repository root. Add it from GitHub and install the plugin:

```bash
claude plugin marketplace add byter11/pr-workbench-plugin
claude plugin install pr-workbench@pr-workbench-plugin
```

The repository is private, so the CLI needs your GitHub credentials (`gh auth login`, or git credentials that can
read it). In the Desktop Code tab, run the same two commands as `/plugin marketplace add …` and `/plugin install …`,
or use the plugin manager. Then start a new Code session (plugins load when a session starts) and enter `/prs`.

For a local checkout, add the repository root rather than its `claude/` folder:

```bash
claude plugin marketplace add /home/mohsin/code/pr-workbench-plugin
```

For a one-off run without installing, point the CLI at the plugin folder:

```bash
claude --plugin-dir /home/mohsin/code/pr-workbench-plugin/claude/plugins/pr-workbench
```

The pane opens beside the transcript on a wide fullscreen terminal, or above the prompt otherwise. Escape closes
it when it has the keyboard; Ctrl+X then X closes it from anywhere.

After editing the plugin source, re-run the install so the copy under `~/.claude/plugins/cache` is refreshed:

```bash
claude plugin install pr-workbench@pr-workbench-plugin
```

## Demo mode

`demo` defaults to `true`. The pane combines real pull requests from `kubernetes/kubernetes` and
`kubernetes/minikube` (for example #144916, #144915, #144914 on Kubernetes and #24254, #24249, #24253, #24251 on
minikube), plus one hidden PR, so all six sections are populated. Numbers, titles, branches, and labels are from
the real PRs; authors, review decisions, and check states are demo values chosen to fill the sections. A small
sample reviews are bundled for all seven visible PRs, generated from their real patches, so the Reviews tab is
populated with findings and hunks immediately and no model call is needed. Windows of each referenced file are
bundled too, so the **▲** / **▼** context rows work offline. The repository checkboxes list both sample
repositories and can be toggled in demo mode.

To use live pull requests, turn demo off in the plugin's configuration:

```bash
claude plugin configure pr-workbench@pr-workbench-plugin
```

Or set it in `settings.json`:

```jsonc
{
  "pluginConfigs": {
    "github-prs": {
      "demo": false
    }
  }
}
```

## Repositories

The Pull Requests tab reads the session repository's origin by default. Checkboxes directly above the sections list
your repositories (the session repository, anything configured, and up to 100 from `gh repo list`); the checked set
is combined into one inbox. Live selections are saved in the plugin store; demo checkboxes reset next session.

To pin a list instead, set `repos` to a comma-separated `owner/repo` list. The single `repo` option still overrides
the origin with one repository:

```jsonc
{
  "pluginConfigs": {
    "github-prs": {
      "demo": false,
      "repos": "byter11/rss-widget,byter11/kindlecast"
    }
  }
}
```

For this checkout the current repository has no open pull requests, so the demo fixtures are the useful first
visual test.

## Card style

`cardStyle` defaults to `plain`: finding cards have no border, with plain spacing between them. Set it to `border`
to restore the rounded, severity-colored cards:

```bash
claude plugin configure pr-workbench@pr-workbench-plugin
```

## Shared core

`hooks/github.ts` is generated from [`shared/github-prs/core.ts`](../../../shared/github-prs/core.ts), the same file
the OpenCode plugin in `opencode/plugins/pr-workbench` loads as `src/github.ts`. The pure PR logic lives there once:
types, `gh` row mapping, the six inbox sections, check and review-decision helpers, the review prompt and its
structured findings block, the Markdown/diff parsers, and the demo fixtures. Host-specific work stays here: the
pane tree, `gh`/`git` calls, `$.store`, timers, and model calls.

Edit the shared file, then refresh both generated copies:

```bash
node scripts/sync-github-prs-core.mjs          # write both copies
node scripts/sync-github-prs-core.mjs --check  # fail when a copy is stale
```

Run `--check` before committing or in CI; it exits non-zero with the stale paths.

## Develop and test

```bash
claude plugin validate .
claude plugin test
```

`tests/prs.test.ts` checks the inbox grouping and the GitHub row mapping, then mounts the pane on the `desktop` and
`terminal` surfaces, presses **Review**, and verifies that the generated review is saved and drawn.

## Files

- `.claude-plugin/plugin.json` — manifest and the `demo` / `repo` / `repos` / `cardStyle` options.
- `hooks/hooks.json` — points the host at `hooks/register.ts`.
- `hooks/register.ts` — pane rendering, finding cards and context expansion, `gh` calls, model calls, timers, and
  `$.store` persistence.
- `hooks/demo-reviews.ts` — pre-generated reviews and real patches for the demo PRs.
- `hooks/github.ts` — generated copy of the shared PR core (see [Shared core](#shared-core)).
- `tests/prs.test.ts` — unit and drawing tests.
