# PR Workbench

A Claude Code mod and an OpenCode desktop plugin that show a repository's pull requests grouped like the GitHub
pulls inbox, with AI review generation. Both plugins share one pure core of PR logic.

## Layout

- `claude/plugins/pr-workbench/` — the Claude Desktop Code tab mod, installed through the marketplace at the repository root
  (`.claude-plugin/marketplace.json`).
- `opencode/plugins/pr-workbench/` — the OpenCode Desktop plugin.
- `shared/github-prs/core.ts` — the canonical PR types, inbox bucketing, review prompt, diff/finding parsers, and
  demo fixtures.
- `scripts/sync-github-prs-core.mjs` — copies the core into both plugins, which each ship a generated
  `github.ts` so their installers stay self-contained.

## Claude Code

```bash
claude plugin marketplace add byter11/pr-workbench-plugin
claude plugin install pr-workbench@pr-workbench-plugin
```

For a local checkout, use `claude plugin marketplace add /home/mohsin/code/pr-workbench-plugin` (the repository
root, not `claude/`).

Then run `/prs` in a Code session. See
[`claude/plugins/pr-workbench/README.md`](claude/plugins/pr-workbench/README.md).

| Pull Requests | Reviews |
| :-: | :-: |
| <img src="claude/plugins/pr-workbench/assets/PRs.png" alt="PR Workbench in the Claude Desktop Code tab, Pull Requests tab" width="420"> | <img src="claude/plugins/pr-workbench/assets/Reviews.png" alt="PR Workbench in the Claude Desktop Code tab, Reviews tab" width="420"> |

## OpenCode

Add the plugin directory to `~/.config/opencode/opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/home/mohsin/code/pr-workbench-plugin/opencode/plugins/pr-workbench"]
}
```

Build it first:

```bash
cd opencode/plugins/pr-workbench
npm install
npm run build
```

See [`opencode/plugins/pr-workbench/README.md`](opencode/plugins/pr-workbench/README.md).

| Pull Requests | Reviews |
| :-: | :-: |
| <img src="opencode/plugins/pr-workbench/assets/PRs.png" alt="PR Workbench in OpenCode Desktop, Pull Requests tab" width="420"> | <img src="opencode/plugins/pr-workbench/assets/Reviews.png" alt="PR Workbench in OpenCode Desktop, Reviews tab" width="420"> |

## Shared core

Edit `shared/github-prs/core.ts`, then refresh both generated copies:

```bash
node scripts/sync-github-prs-core.mjs
node scripts/sync-github-prs-core.mjs --check
```

`--check` exits non-zero when either plugin's generated `github.ts` is stale.

## Checks

```bash
cd claude/plugins/pr-workbench && claude plugin validate . && claude plugin test .
cd opencode/plugins/pr-workbench && npm run typecheck && npm run build
```
