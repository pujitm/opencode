import { Icon } from "@opencode-ai/ui/icon"
import type { Model, Provider } from "@opencode-ai/sdk/v2/client"
import { useNavigate, useParams } from "@solidjs/router"
import { createEffect, createMemo, For, Show, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { CodexModelSelection, CodexTurnInput } from "@/codex/types"
import {
  eventThreadID,
  useCodex,
  type CodexThread,
  type CodexThreadItem,
  type CodexUserInputRequest,
} from "@/codex/context"
import { PromptInput, type PromptInputControls } from "@/components/prompt-input"
import { CommentsProvider } from "@/context/comments"
import { FileProvider } from "@/context/file"
import { useLayout } from "@/context/layout"
import { LocalProvider, useLocal, type ModelSelection } from "@/context/local"
import { usePlatform } from "@/context/platform"
import { PromptProvider, usePrompt, type ContentPart } from "@/context/prompt"
import { SDKProvider } from "@/context/sdk"
import { codexThreadRef, useSpaces } from "@/context/spaces"

export function CodexPage() {
  const params = useParams<{ id?: string }>()
  const codex = useCodex()
  const layout = useLayout()
  const directory = createMemo(
    () =>
      codex.threads().find((thread) => thread.id === params.id)?.cwd ||
      layout.home.selection().directory ||
      layout.projects.list()[0]?.worktree,
  )

  return (
    <Show
      when={directory()}
      keyed
      fallback={
        <div class="flex-1 grid place-items-center p-8 text-center text-v2-text-text-muted">
          Open a project to start a Codex task.
        </div>
      }
    >
      {(cwd) => (
        <SDKProvider directory={cwd}>
          <LocalProvider>
            <FileProvider>
              <PromptProvider>
                <CommentsProvider>
                  <CodexPageContent cwd={cwd} />
                </CommentsProvider>
              </PromptProvider>
            </FileProvider>
          </LocalProvider>
        </SDKProvider>
      )}
    </Show>
  )
}

function CodexPageContent(props: { cwd: string }) {
  const params = useParams<{ id?: string }>()
  const codex = useCodex()
  const spaces = useSpaces()
  const local = useLocal()
  const prompt = usePrompt()
  const platform = usePlatform()
  const navigate = useNavigate()
  const [state, setState] = createStore({
    thread: undefined as CodexThread | undefined,
    cwd: props.cwd,
    loading: false,
    sending: false,
    stream: "",
    turnID: undefined as string | undefined,
    error: undefined as string | undefined,
    modelID: undefined as string | undefined,
    effort: undefined as string | undefined,
  })
  let eventSequence = 0
  let loadVersion = 0

  const modelItems = createMemo<Array<Model & { provider: Provider; latest: boolean }>>(() => {
    const provider: Provider = {
      id: "openai",
      name: "OpenAI Codex",
      source: "api",
      env: [],
      options: {},
      models: {},
    }
    return codex.models().map((model) => ({
      id: model.model,
      providerID: provider.id,
      api: { id: model.model, url: "", npm: "" },
      name: model.displayName,
      family: "codex",
      capabilities: {
        temperature: false,
        reasoning: model.supportedReasoningEfforts.length > 0,
        attachment: model.inputModalities.includes("image"),
        toolcall: true,
        input: {
          text: model.inputModalities.includes("text"),
          audio: model.inputModalities.includes("audio"),
          image: model.inputModalities.includes("image"),
          video: false,
          pdf: false,
        },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      limit: { context: 200_000, output: 0 },
      status: "active",
      options: {},
      headers: {},
      release_date: "",
      variants: Object.fromEntries(model.supportedReasoningEfforts.map((item) => [item.reasoningEffort, {}])),
      provider,
      latest: model.isDefault,
    }))
  })
  const modelSelection = {
    ready: local.model.ready,
    current: () => modelItems().find((model) => model.id === state.modelID),
    recent: () => [],
    list: modelItems,
    cycle(direction: 1 | -1) {
      const models = modelItems()
      if (models.length === 0) return
      const index = models.findIndex((model) => model.id === state.modelID)
      const next = models[(Math.max(index, 0) + direction + models.length) % models.length]
      if (next) this.set({ providerID: next.provider.id, modelID: next.id })
    },
    set(item: { providerID: string; modelID: string } | undefined) {
      const model = codex.models().find((candidate) => candidate.model === item?.modelID)
      setState({
        modelID: model?.model,
        effort: model?.defaultReasoningEffort,
      })
    },
    visible: () => true,
    setVisibility: () => {},
    variant: {
      configured: () => codex.models().find((model) => model.model === state.modelID)?.defaultReasoningEffort,
      selected: () => state.effort,
      current: () =>
        state.effort ?? codex.models().find((model) => model.model === state.modelID)?.defaultReasoningEffort,
      list: () =>
        codex
          .models()
          .find((model) => model.model === state.modelID)
          ?.supportedReasoningEfforts.map((item) => item.reasoningEffort) ?? [],
      set: (effort: string | undefined) => setState("effort", effort),
      cycle() {
        const efforts = this.list()
        if (efforts.length === 0) return
        const index = efforts.indexOf(this.current() ?? "")
        this.set(efforts[(Math.max(index, 0) + 1) % efforts.length])
      },
    },
  } satisfies ModelSelection
  const promptControls = createMemo<PromptInputControls>(() => ({
    agents: {
      available: [],
      options: ["build"],
      current: "build",
      loading: false,
      visible: true,
      select: () => {},
    },
    model: {
      selection: modelSelection,
      paid: true,
      loading: codex.models().length === 0,
    },
    session: {
      tabs: {
        active: () => undefined,
        all: () => [],
        open: () => {},
        setActive: () => {},
      },
      reviewPanel: {
        opened: () => false,
        open: () => {},
      },
    },
  }))
  const approvals = createMemo(() => codex.approvals().filter((approval) => approval.params.threadId === params.id))
  const userInputs = createMemo(() => codex.userInputs().filter((request) => request.threadID === params.id))
  const visibleError = createMemo(() => state.error ?? codex.error())

  createEffect(() => {
    const models = codex.models()
    if (models.some((model) => model.model === state.modelID)) return
    const model = models.find((item) => item.isDefault) ?? models[0]
    if (!model) return
    setState({
      modelID: model.model,
      effort: model.defaultReasoningEffort,
    })
  })

  createEffect(() => {
    const id = params.id
    const version = ++loadVersion
    const activeTurn = id ? untrack(() => codex.activeTurn(id)) : undefined
    untrack(() => prompt.reset())
    setState({
      thread: undefined,
      cwd: props.cwd,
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
    const parts = prompt.current().map((part) => ({ ...part }))
    const input = codexTurnInput(parts)
    if (input.length === 0 || state.sending || state.loading) return
    const routeThreadID = params.id
    const selection: CodexModelSelection = {
      model: state.modelID,
      modelProvider: "openai",
      effort: state.effort,
    }
    if (routeThreadID) codex.markActive(routeThreadID)
    prompt.reset()
    setState({ sending: true, error: undefined, stream: "" })

    const thread = await (async () => {
      if (routeThreadID) {
        return codex.resume(routeThreadID, selection)
      }
      const created = await codex.start(state.cwd || undefined, selection)
      codex.markActive(created.id)
      setState("thread", reconcile(created))
      return created
    })().catch((error) => {
      if (routeThreadID) codex.clearActive(routeThreadID)
      if (params.id === routeThreadID) {
        prompt.set(parts)
        setState({
          sending: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      return undefined
    })
    if (!thread) return

    const response = await codex.turn(thread.id, input, thread.cwd || undefined, selection).catch((error) => {
      codex.clearActive(thread.id)
      if (params.id === routeThreadID) {
        prompt.set(parts)
        setState({
          sending: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      return undefined
    })
    if (!response) return
    if (!routeThreadID) {
      spaces.assign(codexThreadRef(thread.id), spaces.active().id)
      navigate(`/codex/${thread.id}`)
    }
    if (response?.turn.id) {
      codex.markActive(thread.id, response.turn.id)
      if (params.id === thread.id) setState("turnID", response.turn.id)
    }
  }

  const abort = async () => {
    const threadID = params.id ?? state.thread?.id
    if (!threadID || !state.turnID) return
    await codex.interrupt(threadID, state.turnID)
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

        <div class="w-full shrink-0 flex flex-col items-center pb-3 pointer-events-none bg-v2-background-bg-base">
          <div class="w-full max-w-[820px] px-5 pointer-events-auto">
            <PromptInput
              controls={promptControls()}
              submission={{
                working: () => state.sending,
                abort,
                handleSubmit: (event) => {
                  event.preventDefault()
                  if (state.sending) {
                    void abort()
                    return
                  }
                  void send()
                },
              }}
            />
          </div>
          <Show when={visibleError()}>
            {(error) => (
              <div class="pointer-events-auto mx-auto mt-2 w-full max-w-200 px-3 text-12-regular text-v2-state-fg-danger">
                {error()}
              </div>
            )}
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

function codexTurnInput(parts: ContentPart[]): CodexTurnInput[] {
  const text = parts
    .filter((part) => part.type !== "image")
    .map((part) => part.content)
    .join("")
  const input: CodexTurnInput[] = text.trim() ? [{ type: "text", text }] : []
  for (const part of parts) {
    if (part.type !== "image") continue
    if (part.sourcePath) {
      input.push({ type: "localImage", path: part.sourcePath })
      continue
    }
    input.push({ type: "image", url: part.dataUrl })
  }
  return input
}

function runtimeMessage(status: ReturnType<ReturnType<typeof useCodex>["status"]>) {
  if (status.state === "error" || status.state === "unavailable") return status.message
  return "Connect the desktop runtime to continue."
}
