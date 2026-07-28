import { DataProvider } from "@opencode-ai/session-ui/context"
import { SessionTurn } from "@opencode-ai/session-ui/session-turn"
import type {
  Model,
  PermissionRequest,
  Provider,
  QuestionAnswer,
  QuestionRequest,
} from "@opencode-ai/sdk/v2/client"
import { createAutoScroll } from "@opencode-ai/ui/hooks"
import { Spinner } from "@opencode-ai/ui/spinner"
import { useNavigate, useParams } from "@solidjs/router"
import { createEffect, createMemo, For, Match, Show, Switch, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import {
  eventThreadID,
  useCodex,
  type CodexThread,
} from "@/codex/context"
import { projectCodexSession } from "@/codex/session-adapter"
import type { CodexModelSelection, CodexTurnInput } from "@/codex/types"
import { NewSessionView } from "@/components/session"
import { PromptInput, type PromptInputControls } from "@/components/prompt-input"
import { CommentsProvider } from "@/context/comments"
import { FileProvider } from "@/context/file"
import { useLayout } from "@/context/layout"
import { LocalProvider, useLocal, type ModelSelection } from "@/context/local"
import { PromptProvider, usePrompt, type ContentPart } from "@/context/prompt"
import { SDKProvider } from "@/context/sdk"
import { useSettings } from "@/context/settings"
import { codexThreadRef, useSpaces } from "@/context/spaces"
import { ErrorPage } from "@/pages/error"
import {
  createSessionComposerRegionController,
  SessionComposerRegion,
} from "@/pages/session/composer"
import type { SessionComposerController } from "@/pages/session/composer/session-composer-state"
import { SessionPanelFrame, SessionRouteFrame } from "@/pages/session"
import { showToast } from "@/utils/toast"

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
  const settings = useSettings()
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
    responding: undefined as string | undefined,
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
  const projection = createMemo(() =>
    projectCodexSession({
      thread: state.thread,
      directory: state.cwd,
      modelID: state.modelID,
      effort: state.effort,
      models: codex.models(),
      sending: state.sending,
      stream: state.stream,
    }),
  )
  const questionRequest = createMemo<QuestionRequest | undefined>(() => {
    const request = userInputs()[0]
    if (!request) return undefined
    return {
      id: String(request.id),
      sessionID: request.threadID,
      questions: request.questions.map((question) => ({
        header: question.header,
        question: question.question,
        options: question.options ?? [],
        multiple: false,
        custom: question.isOther || !question.options?.length,
      })),
    }
  })
  const permissionRequest = createMemo<PermissionRequest | undefined>(() => {
    const approval = approvals()[0]
    if (!approval) return undefined
    return {
      id: String(approval.id),
      sessionID: params.id ?? "",
      permission: approval.method.includes("commandExecution") ? "bash" : "edit",
      patterns: [approvalCommand(approval.params)],
      metadata: {
        ...approval.params,
        codexRequestID: approval.id,
      },
      always: [],
    }
  })
  const composerState = {
    blocked: () => !!questionRequest() || !!permissionRequest(),
    questionRequest,
    permissionRequest,
    permissionResponding: () => state.responding === permissionRequest()?.id,
    decide(response: "once" | "always" | "reject") {
      const request = approvals().find((approval) => String(approval.id) === permissionRequest()?.id)
      if (!request || state.responding === String(request.id)) return
      setState("responding", String(request.id))
      const decision = response === "once" ? "accept" : response === "always" ? "acceptForSession" : "decline"
      void codex
        .respond(request.id, decision)
        .catch(reportError)
        .finally(() => setState("responding", undefined))
    },
    todos: () => [],
    dock: () => false,
    closing: () => false,
    opening: () => false,
  } satisfies SessionComposerController
  const autoScroll = createAutoScroll({
    working: () => state.sending,
    overflowAnchor: "dynamic",
  })
  const composerRegion = createSessionComposerRegionController({
    state: composerState,
    sessionKey: () => `codex:${params.id ?? "new"}`,
    sessionID: () => params.id,
    prompt,
    ready: () => !state.loading,
    centered: () => true,
    todo: {
      collapsed: () => true,
      onToggle: () => {},
    },
    followup: () => undefined,
    revert: () => undefined,
    onResponseSubmit: autoScroll.resume,
    openParent: () => {},
    setPromptRef: () => {},
    setDockRef: () => {},
  })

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
      responding: undefined,
    })
    if (!id) return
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

      if (method === "turn/completed" && threadID === params.id) {
        setState("sending", false)
        setState("turnID", undefined)
        setState("stream", "")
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
      if (version !== loadVersion || params.id !== id) return undefined
      const message = errorMessage(error)
      setState("error", message)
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
      if (routeThreadID) return codex.resume(routeThreadID, selection)
      const created = await codex.start(state.cwd || undefined, selection)
      codex.markActive(created.id)
      setState("thread", reconcile(created))
      return created
    })().catch((error) => {
      if (routeThreadID) codex.clearActive(routeThreadID)
      if (params.id === routeThreadID) {
        prompt.set(parts)
        setState({ sending: false, error: errorMessage(error) })
        reportError(error)
      }
      return undefined
    })
    if (!thread) return

    const response = await codex.turn(thread.id, input, thread.cwd || undefined, selection).catch((error) => {
      codex.clearActive(thread.id)
      if (params.id === routeThreadID) {
        prompt.set(parts)
        setState({ sending: false, error: errorMessage(error) })
        reportError(error)
      }
      return undefined
    })
    if (!response) return
    if (!routeThreadID) {
      spaces.assign(codexThreadRef(thread.id), spaces.active().id)
      navigate(`/codex/${thread.id}`)
    }
    if (response.turn.id) {
      codex.markActive(thread.id, response.turn.id)
      if (params.id === thread.id) setState("turnID", response.turn.id)
    }
  }

  const abort = async () => {
    const threadID = params.id ?? state.thread?.id
    if (!threadID || !state.turnID) return
    await codex.interrupt(threadID, state.turnID)
  }

  const replyQuestion = async (request: QuestionRequest, answers: QuestionAnswer[]) => {
    const pending = userInputs().find((item) => String(item.id) === request.id)
    if (!pending) return
    await codex.respondUserInput(
      pending.id,
      Object.fromEntries(
        pending.questions.map((question, index) => [question.id, answers[index] ?? []]),
      ),
    )
  }

  const rejectQuestion = async (request: QuestionRequest) => {
    const pending = userInputs().find((item) => String(item.id) === request.id)
    if (!pending) return
    await codex.respondUserInput(pending.id, {})
  }

  const runtimeError = createMemo(() => {
    if (state.error && !state.thread) return state.error
    const status = codex.status()
    if (status.state === "error" || status.state === "unavailable") return status.message
    return undefined
  })

  return (
    <DataProvider
      data={projection().data}
      directory={state.cwd}
      onNavigateToSession={(sessionID) => navigate(`/codex/${sessionID}`)}
      onSessionHref={(sessionID) => `/codex/${sessionID}`}
    >
      <SessionRouteFrame>
        <div
          class="flex-1 min-h-0 flex flex-col md:flex-row"
          classList={{ "gap-2 p-2": settings.general.newLayoutDesigns() }}
        >
          <div class="@container relative shrink-0 flex flex-col min-h-0 h-full flex-1 md:flex-none w-full">
            <SessionPanelFrame
              newLayout={settings.general.newLayoutDesigns()}
              raised={!!params.id}
            >
              <Switch>
                <Match when={runtimeError()}>
                  {(message) => <ErrorPage error={new Error(message())} />}
                </Match>
                <Match when={state.loading}>
                  <div class="flex-1 grid place-items-center">
                    <Spinner />
                  </div>
                </Match>
                <Match when={params.id && state.thread}>
                  <div class="flex-1 min-h-0 overflow-hidden">
                    <div
                      ref={autoScroll.scrollRef}
                      onScroll={autoScroll.handleScroll}
                      onClick={autoScroll.handleInteraction}
                      class="size-full overflow-y-auto"
                    >
                      <div
                        ref={autoScroll.contentRef}
                        role="log"
                        data-slot="session-turn-list"
                        class="flex min-h-full w-full flex-col py-6"
                      >
                        <For each={projection().userMessages}>
                          {(message, index) => (
                            <SessionTurn
                              sessionID={state.thread!.id}
                              messageID={message.id}
                              messages={projection().messages}
                              active={state.sending && index() === projection().userMessages.length - 1}
                              status={projection().status}
                              showReasoningSummaries={settings.general.showReasoningSummaries()}
                              onUserInteracted={autoScroll.pause}
                              classes={{
                                root: "min-w-0 w-full relative md:max-w-200 2xl:max-w-[1000px] md:mx-auto",
                                content: "flex flex-col justify-between !overflow-visible",
                                container: "w-full px-4 md:px-5",
                              }}
                            />
                          )}
                        </For>
                      </div>
                    </div>
                  </div>
                </Match>
                <Match when={true}>
                  <div class="flex-1 min-h-0 overflow-hidden">
                    <NewSessionView worktree="main" />
                  </div>
                </Match>
              </Switch>

              <Show when={!runtimeError()}>
                <SessionComposerRegion
                  controller={composerRegion}
                  question={{
                    onReply: replyQuestion,
                    onReject: rejectQuestion,
                  }}
                  promptInput={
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
                  }
                />
              </Show>
            </SessionPanelFrame>
          </div>
        </div>
      </SessionRouteFrame>
    </DataProvider>
  )

  function reportError(error: unknown) {
    showToast({
      variant: "error",
      title: "Codex request failed",
      description: errorMessage(error),
    })
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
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

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
