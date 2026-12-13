import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { Plugin } from "@opencode/plugin/gui"
import { GitHub } from "./contract"
import {
  LIST_FIELDS,
  mapPull,
  nwoFromRemote,
  DEMO_TEAMS,
  DEMO_VIEWER,
  demoDiff,
  demoPulls,
  type PullsResult,
} from "./github"

/** Demo reviews live under their own namespace, apart from live repository reviews. */
const DEMO_REPO = "byter11/rss-widget-demo"

const CACHE_MS = 30_000
const IDENTITY_MS = 5 * 60_000
const MAX_PATCH = 180_000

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
        timeout: 30_000,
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

  ctx.provide(GitHub, {
    async pulls(input) {
      const fetchedAt = Date.now()

      if (ctx.options.demo === true) {
        return {
          repo: DEMO_REPO,
          viewer: DEMO_VIEWER,
          teams: DEMO_TEAMS,
          pulls: demoPulls(DEMO_REPO),
          fetchedAt,
        }
      }

      const configured = typeof ctx.options.repo === "string" ? ctx.options.repo : undefined

      let repo: string | null = input.repo ?? configured ?? null

      if (!repo) {
        try {
          repo = await resolveRepo(input.directory)
        } catch (error) {
          return {
            repo: null,
            viewer: "",
            teams: [],
            pulls: [],
            error: `${message(error)} Select a session inside this repository, or set the plugin's \`repo\` option.`,
            fetchedAt,
          }
        }
      }

      const cached = cache.get(repo)
      if (!input.force && cached && fetchedAt - cached.at < CACHE_MS) return cached.value

      try {
        const [{ viewer, teams }, listRaw] = await Promise.all([
          identityFor(),
          run("gh", [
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
          ]),
        ])

        const rows = JSON.parse(listRaw) as Array<Record<string, any>>
        const value: PullsResult = {
          repo,
          viewer,
          teams,
          pulls: rows.map((row) => mapPull(row, repo)),
          fetchedAt,
        }

        cache.set(repo, { at: fetchedAt, value })
        return value
      } catch (error) {
        return {
          repo,
          viewer: "",
          teams: [],
          pulls: [],
          error: `${message(error)} Run \`gh auth login\` if the GitHub CLI is not authenticated.`,
          fetchedAt,
        }
      }
    },

    async diff(input) {
      if (ctx.options.demo === true) return demoDiff()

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
        patch: `${patch.slice(0, MAX_PATCH)}\n\n[diff truncated by the OpenCode pull request plugin]`,
        truncated: true,
      }
    },
  })

  ctx.log.write("info", "github pull request plugin loaded")
}
