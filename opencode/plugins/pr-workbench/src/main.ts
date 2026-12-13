import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { Plugin } from "@opencode/plugin/gui"
import { GitHub } from "./contract"
import {
  DEMO_REPOS,
  LIST_FIELDS,
  demoResult,
  mapPull,
  nwoFromRemote,
  type PullsResult,
} from "./github"
import { demoPatch, demoSource } from "./demo-reviews"

const CACHE_MS = 30_000
const IDENTITY_MS = 5 * 60_000
const MAX_PATCH = 180_000
const REPO_LIMIT = 100

interface ExecFailure extends NodeJS.ErrnoException {
  stderr?: string
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export const main: Plugin.MainSetup = (ctx) => {
  const exec = promisify(execFile)
  const cache = new Map<string, { at: number; value: PullsResult }>()
  let identity: { at: number; viewer: string; teams: string[] } | undefined

  async function run(file: string, args: string[]): Promise<string> {
    try {
      const { stdout } = await exec(file, args, {
        timeout: 45_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          NO_COLOR: "1",
          CLICOLOR: "0",
        },
      })

      return String(stdout)
    } catch (error) {
      const failure = error as ExecFailure

      if (failure.code === "ENOENT") {
        throw new Error(`\`${file}\` was not found. Install it and make sure it is on PATH.`)
      }

      const detail = (failure.stderr ?? failure.message ?? "").trim()
      throw new Error(detail || `\`${file} ${args[0] ?? ""}\` failed.`)
    }
  }

  async function identityFor(): Promise<{ viewer: string; teams: string[] }> {
    if (identity && Date.now() - identity.at < IDENTITY_MS) return identity

    const [viewerRaw, teamsRaw] = await Promise.all([
      run("gh", ["api", "user", "--jq", ".login"]),
      run("gh", ["api", "user/teams", "--jq", ".[].slug"]).catch(() => ""),
    ])

    const viewer = viewerRaw.trim()
    const teams = teamsRaw
      .split("\n")
      .map((team) => team.trim())
      .filter(Boolean)

    identity = { at: Date.now(), viewer, teams }
    return identity
  }

  async function resolveRepo(directory: string): Promise<string> {
    const remote = await run("git", ["-C", directory, "remote", "get-url", "origin"])
    const repo = nwoFromRemote(remote)

    if (!repo) throw new Error(`The git remote of ${directory} is not a github.com repository.`)
    return repo
  }

  function configuredRepos(): string[] {
    const raw = ctx.options.repos
    const list = Array.isArray(raw)
      ? raw
      : typeof raw === "string"
        ? raw.split(/[\s,]+/)
        : []

    if (typeof ctx.options.repo === "string") list.push(ctx.options.repo)

    return [...new Set(list.map((repo) => String(repo).trim()).filter((repo) => repo.includes("/")))]
  }

  function sameRepos(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((repo, index) => repo === right[index])
  }

  function demoRepos(selected: readonly string[] | undefined): string[] {
    const allowed = new Set<string>(DEMO_REPOS)
    const picked = (selected ?? []).filter((repo) => allowed.has(repo))
    return picked.length > 0 ? picked : [...DEMO_REPOS]
  }

  async function liveRepos(directory: string, selected?: readonly string[]): Promise<string[]> {
    if (selected && selected.length > 0) return [...selected]

    const configured = configuredRepos()
    if (configured.length > 0) return configured

    return [await resolveRepo(directory)]
  }

  ctx.provide(GitHub, {
    async pulls(input) {
      const fetchedAt = Date.now()

      if (ctx.options.demo === true) {
        const repos = demoRepos(input.repos)
        return demoResult(repos)
      }

      let repos: string[]

      try {
        repos = await liveRepos(input.directory, input.repos)
      } catch (error) {
        return {
          repo: null,
          repos: [],
          viewer: "",
          teams: [],
          pulls: [],
          error: `${message(error)} Select a session inside a GitHub repository, or set the plugin's \`repo\` or \`repos\` option.`,
          fetchedAt,
        }
      }

      if (repos.length === 0) {
        return { repo: null, repos: [], viewer: "", teams: [], pulls: [], fetchedAt }
      }

      const key = repos.slice().sort((left, right) => left.localeCompare(right))
      const cached = cache.get(key.join(","))
      if (!input.force && cached && fetchedAt - cached.at < CACHE_MS) return cached.value

      try {
        const { viewer, teams } = await identityFor()
        const errors: string[] = []

        const lists = await Promise.all(
          key.map(async (repo) => {
            try {
              const listRaw = await run("gh", [
                "pr",
                "list",
                "-R",
                repo,
                "--state",
                "open",
                "--limit",
                "100",
                "--json",
                LIST_FIELDS,
              ])
              const rows = JSON.parse(listRaw) as Array<Record<string, any>>
              return rows.map((row) => mapPull(row, repo))
            } catch (error) {
              errors.push(`${repo}: ${message(error)}`)
              return []
            }
          }),
        )

        const value: PullsResult = {
          repo: key[0] ?? null,
          repos: key,
          viewer,
          teams,
          pulls: lists.flat(),
          ...(errors.length > 0
            ? {
                error: `${errors.join(" · ")} Run \`gh auth login\` if the GitHub CLI is not authenticated.`,
              }
            : {}),
          fetchedAt,
        }

        cache.set(key.join(","), { at: fetchedAt, value })
        return value
      } catch (error) {
        return {
          repo: repos[0] ?? null,
          repos,
          viewer: "",
          teams: [],
          pulls: [],
          error: `${message(error)} Run \`gh auth login\` if the GitHub CLI is not authenticated.`,
          fetchedAt,
        }
      }
    },

    async repositories(input) {
      if (ctx.options.demo === true) return [...DEMO_REPOS]

      const repos = new Set<string>(configuredRepos())

      try {
        repos.add(await resolveRepo(input.directory))
      } catch {
        // A session outside GitHub can still browse gh repo list.
      }

      try {
        const raw = await run("gh", [
          "repo",
          "list",
          "--limit",
          String(REPO_LIMIT),
          "--json",
          "nameWithOwner",
          "--jq",
          ".[].nameWithOwner",
        ])

        for (const repo of raw.split(/\r?\n/)) {
          const value = repo.trim()
          if (value.includes("/")) repos.add(value)
        }
      } catch {
        // Return the known repositories even when gh repo list fails.
      }

      return [...repos].sort((left, right) => left.localeCompare(right))
    },

    async diff(input) {
      if (ctx.options.demo === true) {
        const patch = demoPatch(input.repo, input.number)
        if (patch === undefined) {
          throw new Error(`This demo pull request has no bundled diff for #${input.number}.`)
        }

        return { patch, truncated: false }
      }

      const patch = await run("gh", [
        "pr",
        "diff",
        String(input.number),
        "-R",
        input.repo,
        "--patch",
        "--color",
        "never",
      ])

      if (patch.length <= MAX_PATCH) return { patch, truncated: false }

      return {
        patch: `${patch.slice(0, MAX_PATCH)}\n\n[diff truncated by the PR Workbench plugin]`,
        truncated: true,
      }
    },

    async file(input) {
      if (ctx.options.demo === true) {
        const text = demoSource(input.repo, input.number, input.path)
        if (text === undefined) throw new Error(`No demo source for ${input.path}.`)
        return { text }
      }

      const path = input.path.split("/").map((part) => encodeURIComponent(part)).join("/")
      const text = await run("gh", [
        "api",
        "-H",
        "Accept: application/vnd.github.raw",
        `repos/${input.repo}/contents/${path}?ref=${encodeURIComponent(input.ref)}`,
      ])

      return { text }
    },
  })

  ctx.log.write("info", "PR Workbench OpenCode plugin loaded")
}
