import { Icon } from "@opencode-ai/ui/icon"
import { useNavigate, useParams } from "@solidjs/router"
import { createEffect, createMemo, For, Show, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import {
  eventThreadID,
  useCodex,
  type CodexThread,
  type CodexThreadItem,
  type CodexUserInputRequest,
} from "@/codex/context"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { codexThreadRef, useSpaces } from "@/context/spaces"

export function CodexPage() {
  const params = useParams<{ id?: string }>()
  const codex = useCodex()
  const spaces = useSpaces()
  const layout = useLayout()
  const platform = usePlatform()
  const navigate = useNavigate()
  const [state, setState] = createStore({
    thread: undefined as CodexThread | undefined,
    prompt: "",
    cwd: "",
    loading: false,
    sending: false,
    stream: "",
    turnID: undefined as string | undefined,
    error: undefined as string | undefined,
  })
  let eventSequence = 0
  let loadVersion = 0

  const projects = createMemo(() => layout.projects.list())
  const approvals = createMemo(() => codex.approvals().filter((approval) => approval.params.threadId === params.id))
  const userInputs = createMemo(() => codex.userInputs().filter((request) => request.threadID === params.id))
  const visibleError = createMemo(() => state.error ?? codex.error())

  createEffect(() => {
    if (state.cwd || projects().length === 0) return
    setState("cwd", projects()[0]?.worktree ?? "")
  })

  createEffect(() => {
    const id = params.id
    const version = ++loadVersion
    const activeTurn = id ? untrack(() => codex.activeTurn(id)) : undefined
    setState({
      thread: undefined,
      prompt: "",
      cwd: "",
      loading: Boolean(id),
      sending: activeTurn !== undefined,
      stream: "",
      turnID: activeTurn ?? undefined,
      error: undefined,
    })
    if (!id) {
      return
    }
    void load(id, true, version)
  })

  createEffect(() => {
    for (const latest of codex.events()) {
      if (latest.sequence <= eventSequence) continue
      eventSequence = latest.sequence
      if (latest.event.type !== "notification") continue
      const threadID = eventThreadID(latest.event.message)
      const method = latest.event.message.method

      if (method === "turn/started" && threadID) {
        const turn = record(record(latest.event.message.params)?.turn)
        if (threadID === params.id) {
          setState("sending", true)
          if (typeof turn?.id === "string") setState("turnID", turn.id)
        }
      }

      if (method === "turn/completed" && threadID) {
        if (threadID === params.id) {
          setState("sending", false)
          setState("turnID", undefined)
          setState("stream", "")
        }
      }

      if (threadID !== params.id) continue

      if (method === "item/agentMessage/delta") {
        const delta = record(latest.event.message.params)?.delta
        if (typeof delta === "string") setState("stream", (text) => text + delta)
        continue
      }

      if (method === "item/completed" || method === "turn/completed") {
        if (params.id) void load(params.id, false)
      }
    }
  })

  async function load(id: string, showLoading = true, version = ++loadVersion) {
    if (showLoading) setState("loading", true)
    setState("error", undefined)
    const thread = await codex.read(id).catch((error) => {
      if (version !== loadVersion || params.id !== id) return
      setState("error", error instanceof Error ? error.message : String(error))
      return undefined
    })
    if (version !== loadVersion || params.id !== id) return
    if (thread) {
      const activeTurn = thread.turns.findLast((turn) => turn.status === "inProgress")
      if (activeTurn) {
        codex.markActive(id, activeTurn.id)
        setState("sending", true)
        setState("turnID", activeTurn.id)
      }
      setState("thread", reconcile(thread))
      setState("cwd", thread.cwd)
    }
    setState("loading", false)
  }

  async function send() {
    const prompt = state.prompt.trim()
    if (!prompt || state.sending || state.loading) return
    const routeThreadID = params.id
    if (routeThreadID) codex.markActive(routeThreadID)
    setState({ sending: true, error: undefined, prompt: "", stream: "" })

    const thread = await (async () => {
      if (routeThreadID) {
        return codex.resume(routeThreadID)
      }
      const created = await codex.start(state.cwd || undefined)
      codex.markActive(created.id)
      spaces.assign(codexThreadRef(created.id), spaces.active().id)
      setState("thread", reconcile(created))
      navigate(`/codex/${created.id}`)
      return created
    })().catch((error) => {
      if (routeThreadID) codex.clearActive(routeThreadID)
      if (params.id === routeThreadID) {
        setState({
          sending: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      return undefined
    })
    if (!thread) return

    const response = await codex.turn(thread.id, prompt, thread.cwd || undefined).catch((error) => {
      codex.clearActive(thread.id)
      if (params.id === thread.id) {
        setState({
          sending: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      return undefined
    })
    if (response?.turn.id) {
      codex.markActive(thread.id, response.turn.id)
      if (params.id === thread.id) setState("turnID", response.turn.id)
    }
  }

  return (
    <div class="m-2 min-h-0 flex-1 self-stretch overflow-hidden rounded-[10px] bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)] flex flex-col">
      <header class="h-14 shrink-0 border-b border-v2-border-border-base px-4 flex items-center gap-3">
        <div class="size-8 rounded-lg bg-v2-background-bg-layer-01 grid place-items-center text-v2-icon-icon-base">
          <Icon name="terminal" size="small" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-14-medium text-v2-text-text-base">
            {state.thread?.name || state.thread?.preview || "New Codex task"}
          </div>
          <div class="truncate text-11-regular text-v2-text-text-muted">
            {state.thread?.cwd || state.cwd || "Choose a project"}
          </div>
        </div>
        <span
          class="rounded-full px-2 py-1 text-11-medium"
          classList={{
            "bg-v2-state-bg-success text-v2-state-fg-success": codex.status().state === "ready",
            "bg-v2-state-bg-warning text-v2-state-fg-warning": codex.status().state === "starting",
            "bg-v2-background-bg-layer-01 text-v2-text-text-muted":
              codex.status().state !== "ready" && codex.status().state !== "starting",
          }}
        >
          {codex.status().state}
        </span>
        <Show when={params.id}>
          <button
            type="button"
            class="h-8 px-3 rounded-lg text-12-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.98]"
            onClick={() => platform.openLink(`codex://threads/${params.id}`)}
          >
            Open in ChatGPT
          </button>
        </Show>
      </header>

      <Show
        when={codex.status().state !== "unavailable" && codex.status().state !== "error"}
        fallback={
          <div class="flex-1 grid place-items-center p-8">
            <div class="max-w-md text-center">
              <div class="mx-auto size-12 rounded-2xl bg-v2-background-bg-layer-01 grid place-items-center text-v2-icon-icon-muted">
                <Icon name="terminal" />
              </div>
              <h1 class="mt-4 text-18-medium text-v2-text-text-base">Codex runtime unavailable</h1>
              <p class="mt-2 text-13-regular leading-6 text-v2-text-text-muted">{runtimeMessage(codex.status())}</p>
            </div>
          </div>
        }
      >
        <div class="flex-1 min-h-0 overflow-y-auto">
          <div class="mx-auto max-w-[820px] px-5 py-8">
            <Show
              when={params.id}
              fallback={
                <div class="min-h-[44vh] flex flex-col items-center justify-center text-center">
                  <div class="size-14 rounded-2xl bg-v2-background-bg-layer-01 grid place-items-center text-v2-icon-icon-base">
                    <Icon name="terminal" />
                  </div>
                  <h1 class="mt-5 text-20-medium text-v2-text-text-base">Official Codex, organized your way</h1>
                  <p class="mt-2 max-w-lg text-13-regular leading-6 text-v2-text-text-muted">
                    Threads, tools, sandboxing, approvals, skills, and history are powered by your local Codex
                    app-server.
                  </p>
                </div>
              }
            >
              <Show
                when={!state.loading}
                fallback={<div class="py-20 text-center text-v2-text-text-muted">Loading thread…</div>}
              >
                <For each={state.thread?.turns ?? []}>{(turn) => <CodexTurnView turn={turn} />}</For>
                <Show when={state.stream}>
                  <article class="mb-6 pl-11">
                    <div class="whitespace-pre-wrap text-14-regular leading-7 text-v2-text-text-base">
                      {state.stream}
                    </div>
                  </article>
                </Show>
              </Show>
            </Show>

            <For each={userInputs()}>
              {(request) => (
                <CodexUserInputCard
                  request={request}
                  onSubmit={(answers) => codex.respondUserInput(request.id, answers)}
                />
              )}
            </For>

            <For each={approvals()}>
              {(approval) => (
                <div class="mb-4 rounded-xl border border-v2-state-border-warning bg-v2-state-bg-warning p-4">
                  <div class="flex items-start gap-3">
                    <Icon name="shield" class="mt-0.5 text-v2-state-fg-warning" />
                    <div class="min-w-0 flex-1">
                      <div class="text-13-medium text-v2-text-text-base">Codex needs approval</div>
                      <div class="mt-1 break-words font-mono text-12-regular text-v2-text-text-base">
                        {approvalCommand(approval.params)}
                      </div>
                      <div class="mt-3 flex gap-2">
                        <button
                          type="button"
                          class="h-8 px-3 rounded-lg bg-v2-background-bg-accent text-v2-text-text-inverse text-12-medium active:scale-[0.98]"
                          onClick={() => void codex.respond(approval.id, "accept")}
                        >
                          Allow once
                        </button>
                        <button
                          type="button"
                          class="h-8 px-3 rounded-lg bg-v2-background-bg-layer-01 text-v2-text-text-base text-12-medium active:scale-[0.98]"
                          onClick={() => void codex.respond(approval.id, "decline")}
                        >
                          Decline
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </For>
          </div>
        </div>

        <div class="shrink-0 px-4 pb-4">
          <div class="mx-auto max-w-[820px] rounded-2xl border border-v2-border-border-base bg-v2-background-bg-layer-01 p-2 shadow-[var(--v2-elevation-raised)]">
            <Show when={!params.id}>
              <div class="px-2 pt-1 pb-2 flex items-center gap-2">
                <Icon name="folder" size="small" class="text-v2-icon-icon-muted" />
                <select
                  class="min-w-0 flex-1 bg-transparent text-12-medium text-v2-text-text-base outline-none"
                  value={state.cwd}
                  onChange={(event) => setState("cwd", event.currentTarget.value)}
                >
                  <For each={projects()}>
                    {(project) => (
                      <option value={project.worktree}>{project.name || shortPath(project.worktree)}</option>
                    )}
                  </For>
                </select>
              </div>
            </Show>
            <textarea
              class="block min-h-20 max-h-48 w-full resize-none bg-transparent px-3 py-2 text-14-regular leading-6 text-v2-text-text-base placeholder:text-v2-text-text-muted outline-none"
              placeholder={params.id ? "Continue this Codex task…" : "What should Codex work on?"}
              value={state.prompt}
              disabled={!codex.connected() || state.loading || state.sending}
              onInput={(event) => setState("prompt", event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
                event.preventDefault()
                void send()
              }}
            />
            <div class="px-2 pb-1 flex items-center justify-between">
              <span class="text-11-regular text-v2-text-text-muted">↵ send · ⇧↵ newline</span>
              <Show
                when={state.sending && state.turnID}
                fallback={
                  <button
                    type="button"
                    class="size-8 rounded-lg bg-v2-background-bg-accent text-v2-text-text-inverse grid place-items-center disabled:opacity-40 active:scale-[0.97]"
                    disabled={!state.prompt.trim() || !codex.connected() || state.sending}
                    aria-label="Send to Codex"
                    onClick={() => void send()}
                  >
                    <Icon name="arrow-up" size="small" />
                  </button>
                }
              >
                <button
                  type="button"
                  class="size-8 rounded-lg bg-v2-state-bg-danger text-v2-state-fg-danger grid place-items-center active:scale-[0.97]"
                  aria-label="Stop Codex turn"
                  onClick={() => {
                    if (params.id && state.turnID) void codex.interrupt(params.id, state.turnID)
                  }}
                >
                  <Icon name="stop" size="small" />
                </button>
              </Show>
            </div>
          </div>
          <Show when={visibleError()}>
            {(error) => <div class="mx-auto mt-2 max-w-[820px] text-12-regular text-v2-state-fg-danger">{error()}</div>}
          </Show>
        </div>
      </Show>
    </div>
  )
}

function CodexUserInputCard(props: {
  request: CodexUserInputRequest
  onSubmit: (answers: Record<string, string[]>) => Promise<void>
}) {
  const [state, setState] = createStore({
    answers: {} as Record<string, string>,
    submitting: false,
    error: undefined as string | undefined,
  })
  const complete = createMemo(() =>
    props.request.questions.every((question) => Boolean(state.answers[question.id]?.trim())),
  )

  const submit = async () => {
    if (!complete() || state.submitting) return
    setState({ submitting: true, error: undefined })
    await props
      .onSubmit(
        Object.fromEntries(
          props.request.questions.map((question) => [question.id, [state.answers[question.id]?.trim() ?? ""]]),
        ),
      )
      .catch((error) => {
        setState("error", error instanceof Error ? error.message : String(error))
        setState("submitting", false)
      })
  }

  return (
    <form
      class="mb-4 rounded-xl border border-v2-border-border-focus bg-v2-background-bg-layer-01 p-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div class="flex items-start gap-3">
        <Icon name="help" class="mt-0.5 text-v2-icon-icon-accent" />
        <div class="min-w-0 flex-1">
          <div class="text-13-medium text-v2-text-text-base">Codex has a question</div>
          <For each={props.request.questions}>
            {(question) => {
              const optionSelected = () =>
                question.options?.some((option) => option.label === state.answers[question.id]) ?? false
              return (
                <fieldset class="mt-4">
                  <legend class="text-12-medium text-v2-text-text-base">{question.header}</legend>
                  <p class="mt-1 text-12-regular leading-5 text-v2-text-text-base">{question.question}</p>
                  <Show when={question.options?.length}>
                    <div class="mt-2 grid gap-2">
                      <For each={question.options ?? []}>
                        {(option) => (
                          <button
                            type="button"
                            class="rounded-lg border px-3 py-2 text-left active:scale-[0.995]"
                            classList={{
                              "border-v2-border-border-focus bg-v2-overlay-simple-overlay-pressed":
                                state.answers[question.id] === option.label,
                              "border-v2-border-border-base hover:bg-v2-overlay-simple-overlay-hover":
                                state.answers[question.id] !== option.label,
                            }}
                            onClick={() => setState("answers", question.id, option.label)}
                          >
                            <span class="block text-12-medium text-v2-text-text-base">{option.label}</span>
                            <span class="mt-0.5 block text-11-regular text-v2-text-text-muted">
                              {option.description}
                            </span>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={!question.options?.length || question.isOther}>
                    <input
                      type={question.isSecret ? "password" : "text"}
                      class="mt-2 h-9 w-full rounded-lg border border-v2-border-border-base bg-v2-background-bg-base px-3 text-12-regular text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                      placeholder={question.options?.length ? "Other…" : "Your answer…"}
                      value={optionSelected() ? "" : (state.answers[question.id] ?? "")}
                      onInput={(event) => setState("answers", question.id, event.currentTarget.value)}
                    />
                  </Show>
                </fieldset>
              )
            }}
          </For>
          <Show when={state.error}>
            {(error) => <p class="mt-3 text-12-regular text-v2-state-fg-danger">{error()}</p>}
          </Show>
          <div class="mt-4 flex justify-end">
            <button
              type="submit"
              class="h-8 rounded-lg bg-v2-background-bg-accent px-3 text-12-medium text-v2-text-text-inverse disabled:opacity-40 active:scale-[0.98]"
              disabled={!complete() || state.submitting}
            >
              {state.submitting ? "Sending…" : "Continue"}
            </button>
          </div>
        </div>
      </div>
    </form>
  )
}

function CodexTurnView(props: { turn: { id: string; items: CodexThreadItem[]; status: string } }) {
  return (
    <section class="mb-8">
      <For each={props.turn.items}>{(item) => <CodexItem item={item} />}</For>
    </section>
  )
}

function CodexItem(props: { item: CodexThreadItem }) {
  return (
    <Show
      when={props.item.type !== "userMessage"}
      fallback={
        <article class="mb-5 ml-auto max-w-[78%] rounded-2xl rounded-br-md bg-v2-background-bg-layer-01 px-4 py-3">
          <div class="whitespace-pre-wrap text-14-regular leading-6 text-v2-text-text-base">{userText(props.item)}</div>
        </article>
      }
    >
      <Show when={props.item.type === "agentMessage"}>
        <article class="mb-6 pl-11 relative">
          <div class="absolute left-0 top-0 size-7 rounded-lg bg-v2-background-bg-layer-01 grid place-items-center text-v2-icon-icon-base">
            <Icon name="terminal" size="small" />
          </div>
          <div class="whitespace-pre-wrap text-14-regular leading-7 text-v2-text-text-base">
            {props.item.text ?? ""}
          </div>
        </article>
      </Show>
      <Show when={props.item.type === "plan"}>
        <article class="mb-6 ml-11 rounded-xl border border-v2-border-border-base bg-v2-background-bg-layer-01 px-4 py-3">
          <div class="mb-1 text-11-medium uppercase tracking-[0.08em] text-v2-text-text-muted">Plan</div>
          <div class="whitespace-pre-wrap text-13-regular leading-6 text-v2-text-text-base">
            {props.item.text ?? ""}
          </div>
        </article>
      </Show>
      <Show when={props.item.type === "reasoning"}>
        <details class="mb-4 ml-11 rounded-lg bg-v2-background-bg-layer-01 px-3 py-2 text-12-regular text-v2-text-text-muted">
          <summary class="cursor-default text-12-medium">Reasoning</summary>
          <div class="mt-2 whitespace-pre-wrap leading-5">{reasoningText(props.item)}</div>
        </details>
      </Show>
      <Show when={props.item.type === "commandExecution"}>
        <div class="mb-4 ml-11 overflow-hidden rounded-xl border border-v2-border-border-base bg-v2-background-bg-deep">
          <div class="px-3 py-2 flex items-center gap-2 border-b border-v2-border-border-base">
            <Icon name="terminal" size="small" class="text-v2-icon-icon-muted" />
            <code class="min-w-0 flex-1 truncate text-12-regular text-v2-text-text-base">
              {commandText(props.item)}
            </code>
          </div>
          <Show when={commandOutput(props.item)}>
            <pre class="max-h-64 overflow-auto p-3 text-11-regular leading-5 text-v2-text-text-muted select-text">
              {commandOutput(props.item)}
            </pre>
          </Show>
        </div>
      </Show>
      <Show when={props.item.type === "fileChange"}>
        <div class="mb-4 ml-11 rounded-xl border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 text-12-regular text-v2-text-text-base">
          <Icon name="edit" size="small" class="mr-2 inline text-v2-icon-icon-muted" />
          Applied file changes
        </div>
      </Show>
      <Show when={toolItem(props.item)}>
        <div class="mb-4 ml-11 rounded-xl border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 text-12-regular text-v2-text-text-base">
          <Icon name="code" size="small" class="mr-2 inline text-v2-icon-icon-muted" />
          {toolLabel(props.item)}
        </div>
      </Show>
    </Show>
  )
}

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  return value as Record<string, unknown>
}

function userText(item: CodexThreadItem) {
  if (item.type !== "userMessage") return ""
  return (item.content ?? [])
    .flatMap((content) =>
      typeof content !== "string" && content.type === "text" && content.text ? [content.text] : [],
    )
    .join("\n")
}

function reasoningText(item: CodexThreadItem) {
  if (item.type !== "reasoning") return ""
  return [
    ...(item.summary ?? []),
    ...(item.content ?? []).filter((content): content is string => typeof content === "string"),
  ].join("\n")
}

function commandText(item: CodexThreadItem) {
  return item.type === "commandExecution" ? (item.command ?? "") : ""
}

function commandOutput(item: CodexThreadItem) {
  return item.type === "commandExecution" ? (item.aggregatedOutput ?? "") : ""
}

function toolItem(item: CodexThreadItem) {
  return ["mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "subAgentActivity", "webSearch"].includes(item.type)
}

function toolLabel(item: CodexThreadItem) {
  if (typeof item.tool === "string") return item.tool
  if (item.type === "webSearch") return "Web search"
  if (item.type === "subAgentActivity") return "Sub-agent activity"
  return item.type
}

function approvalCommand(params: Record<string, unknown>) {
  if (typeof params.command === "string") return params.command
  if (typeof params.reason === "string") return params.reason
  return "Review the requested tool action."
}

function shortPath(path: string) {
  const parts = path.replaceAll("\\", "/").split("/").filter(Boolean)
  return parts.at(-1) || path
}

function runtimeMessage(status: ReturnType<ReturnType<typeof useCodex>["status"]>) {
  if (status.state === "error" || status.state === "unavailable") return status.message
  return "Connect the desktop runtime to continue."
}
