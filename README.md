# GitHub PR plugins

A Claude Code mod and an OpenCode desktop plugin that show a repository's pull requests grouped like the GitHub
pulls inbox, with AI review generation. Both plugins share one pure core of PR logic.

## Layout

- `claude/plugins/github-prs/` — the Claude Desktop Code tab mod, installed through the marketplace at
  `claude/` (`.claude-plugin/marketplace.json`).
- `opencode/plugins/github-prs/` — the OpenCode Desktop plugin.
- `shared/github-prs/core.ts` — the canonical PR types, inbox bucketing, review prompt, diff/finding parsers, and
  demo fixtures.
- `scripts/sync-github-prs-core.mjs` — copies the core into both plugins, which each ship a generated
  `github.ts` so their installers stay self-contained.

## Claude Code

```bash
claude plugin marketplace add byter11/github-prs-plugins
claude plugin install github-prs@rss-widget
```

The repository is private, so the CLI needs GitHub credentials that can read it. For a local checkout, use
`claude plugin marketplace add /home/mohsin/code/github-prs-plugins` (the repository root, not `claude/`).

Then run `/prs` in a Code session. See
[`claude/plugins/github-prs/README.md`](claude/plugins/github-prs/README.md).

## OpenCode

Add the plugin directory to `~/.config/opencode/opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/home/mohsin/code/github-prs-plugins/opencode/plugins/github-prs"]
}
```

Build it first:

```bash
cd opencode/plugins/github-prs
npm install
npm run build
```

See [`opencode/plugins/github-prs/README.md`](opencode/plugins/github-prs/README.md).

## Shared core

Edit `shared/github-prs/core.ts`, then refresh both generated copies:

```bash
node scripts/sync-github-prs-core.mjs
node scripts/sync-github-prs-core.mjs --check
```

`--check` exits non-zero when either plugin's generated `github.ts` is stale.

## Checks

```bash
cd claude/plugins/github-prs && claude plugin validate . && claude plugin test .
cd opencode/plugins/github-prs && npm run typecheck && npm run build
```
