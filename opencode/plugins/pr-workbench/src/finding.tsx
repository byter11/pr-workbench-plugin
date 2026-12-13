import { For, Show, createSignal } from "solid-js"
import type { SetupContext } from "@opencode/plugin/gui"
import { GitHub } from "./contract"
import { demoSource } from "./demo-reviews"
import { demoFile } from "./github"
import type { definition, ReviewItem } from "./definition"
type Ctx = SetupContext<typeof definition>
type Finding = NonNullable<ReviewItem["findings"]>[number]

function severityTone(severity: Finding["severity"]): string {
  if (severity === "blocking") return "danger"
  if (severity === "major") return "warning"
  return "info"
}

function findingText(item: ReviewItem, finding: Finding): string {
  const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`
  const parts = [`${finding.severity.toUpperCase()}  ${location}`, "", finding.title]
  if (finding.body) parts.push("", finding.body)

  if (finding.hunk) {
    parts.push("")
    for (const line of finding.hunk.lines) {
      if (line.kind === "meta") continue
      const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
      parts.push(`${marker}${line.text}`)
    }
  }

  return parts.join("\n")
}

export function FindingCard(props: {
  ctx: Ctx
  item: ReviewItem
  finding: Finding
}) {
  const ui = props.ctx.ui
  const [open, setOpen] = createSignal(false)
  const [source, setSource] = createSignal<string[]>()
  const [extra, setExtra] = createSignal({ up: 0, down: 0 })
  const [loading, setLoading] = createSignal(false)
  const hunk = () => props.finding.hunk
  const tone = () => severityTone(props.finding.severity)

  const setLines = (text: string) => {
    const lines = text.split(/\r?\n/)
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
    setSource(lines)
    return lines
  }

  const ensureSource = async () => {
    if (source()) return source()

    // Demo sources live in the GUI bundle, so they keep working even when the Electron main
    // process has not reloaded the plugin's IPC methods yet.
    if (props.item.demo === true) {
      const text =
        demoSource(props.item.repo, props.item.number, props.finding.file) ??
        demoFile(props.finding.file)
      if (text !== undefined) return setLines(text)
    }

    setLoading(true)
    try {
      const ref = props.item.headOid ?? props.item.headRef ?? "HEAD"
      const result = await props.ctx.main(GitHub).file(
        {
          repo: props.item.repo,
          number: props.item.number,
          ref,
          path: props.finding.file,
        },
        { signal: props.ctx.signal },
      )
      return setLines(result.text)
    } catch (error) {
      props.ctx.toast.show({
        variant: "error",
        title: "Could not load context",
        description: error instanceof Error ? error.message : String(error),
        duration: 5000,
      })
      return undefined
    } finally {
      setLoading(false)
    }
  }

  const expand = async (side: "up" | "down", step = 10) => {
    setOpen(true)
    const lines = await ensureSource()
    if (!lines) return
    setExtra((current) => ({ ...current, [side]: current[side] + step }))
  }

  const above = () => {
    const value = hunk()
    if (!value) return []
    const current = extra().up
    const lines = source()
    if (current <= 0 || !lines) return []
    const start = Math.max(1, value.newStart - current)
    return Array.from({ length: value.newStart - start }, (_, index) => ({
      number: start + index,
      text: lines[start + index - 1] ?? "",
    }))
  }

  const below = () => {
    const value = hunk()
    if (!value) return []
    const current = extra().down
    const lines = source()
    if (current <= 0 || !lines) return []
    const start = value.newStart + Math.max(value.newCount, 1)
    const count = Math.min(current, Math.max(0, lines.length - start + 1))
    return Array.from({ length: count }, (_, index) => ({
      number: start + index,
      text: lines[start + index - 1] ?? "",
    }))
  }

  const copy = () => {
    void props.ctx.system.copy(findingText(props.item, props.finding))
    props.ctx.toast.show({ variant: "success", title: "Copied finding", duration: 2500 })
  }

  const target = (line: { oldLine?: number; newLine?: number; kind: string }) =>
    props.finding.line !== undefined &&
    (line.kind === "del" ? line.oldLine === props.finding.line : line.newLine === props.finding.line)

  return (
    <div class="ogp-finding">
      <div class="ogp-finding-head">
        <span class="ogp-finding-sev" data-tone={tone()}>
          {props.finding.severity}
        </span>
        <button
          class="ogp-finding-file"
          onClick={() =>
            props.ctx.system.openExternal(props.finding.url ?? props.item.url)
          }
        >
          {props.finding.line === undefined
            ? props.finding.file
            : `${props.finding.file}:${props.finding.line}`}
        </button>
        <span class="ogp-spacer" />
        <Show when={hunk()}>
          <button
            class="ogp-mini"
            title={open() ? "Hide changes" : "Show changes"}
            onClick={() => setOpen((value) => !value)}
          >
            {"</>"}
          </button>
        </Show>
        <button
          class="ogp-mini"
          title="Copy finding"
          onClick={copy}
        >
          <ui.Icon name="copy" size="small" />
        </button>
      </div>

      <div class="ogp-finding-title">{props.finding.title}</div>
      <Show when={props.finding.body}>
        <ui.Markdown text={props.finding.body} />
      </Show>

      <Show when={open() && hunk()}>
        {(value) => (
          <div class="ogp-hunk-wrap">
            <button class="ogp-context-btn" disabled={loading()} onClick={() => void expand("up")}>
              ▲ 10 lines
            </button>
            <div class="ogp-hunk">
              <For each={above()}>
              {(line) => (
                <div class="ogp-hunk-line ogp-context-line">
                  <span class="ogp-hunk-no">{line.number}</span>
                  <span class="ogp-hunk-mark"> </span>
                  <span class="ogp-hunk-code">{line.text}</span>
                </div>
              )}
              </For>
              <For each={value().lines}>
              {(line, index) => {
                const number = line.kind === "del" ? line.oldLine : line.newLine
                const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
                return (
                  <div
                    class="ogp-hunk-line"
                    data-kind={line.kind}
                    data-target={target(line) ? "true" : undefined}
                  >
                    <span class="ogp-hunk-no">{number ?? ""}</span>
                    <span class="ogp-hunk-mark">{marker}</span>
                    <span class="ogp-hunk-code">{line.text}</span>
                  </div>
                )
              }}
              </For>
              <For each={below()}>
                {(line) => (
                  <div class="ogp-hunk-line ogp-context-line">
                    <span class="ogp-hunk-no">{line.number}</span>
                    <span class="ogp-hunk-mark"> </span>
                    <span class="ogp-hunk-code">{line.text}</span>
                  </div>
                )}
              </For>
            </div>
            <button class="ogp-context-btn" disabled={loading()} onClick={() => void expand("down")}>
              ▼ 10 lines
            </button>
          </div>
        )}
      </Show>
    </div>
  )
}
