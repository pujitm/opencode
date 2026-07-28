import { createSimpleContext } from "@opencode-ai/ui/context"
import { createMemo, onCleanup, onMount } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { usePlatform } from "@/context/platform"
import type {
  CodexModelSelection,
  CodexRpcMessage,
  CodexRuntimeModel,
  CodexRuntimeEvent,
  CodexRuntimeStatus,
  CodexTurnInput,
} from "./types"

export type CodexThreadItem = {
  type: string
  id?: string
  content?: Array<{ type: string; text?: string }> | string[]
  text?: string
  summary?: string[]
  command?: string
  cwd?: string
  status?: string
  aggregatedOutput?: string | null
  exitCode?: number | null
  changes?: Array<{ path?: string; kind?: string }>
  [key: string]: unknown
}

export type CodexTurn = {
  id: string
  items: CodexThreadItem[]
  status: string
  error: { message?: string } | null
}

export type CodexThread = {
  id: string
  name: string | null
  preview: string
  cwd: string
  createdAt: number
  updatedAt: number
  recencyAt: number | null
  status: unknown
  gitInfo: { branch?: string; repositoryUrl?: string } | null
  turns: CodexTurn[]
}

type SequencedEvent = {
  sequence: number
  event: CodexRuntimeEvent
}

type PendingApproval = {
  id: number | string
  method: string
  params: Record<string, unknown>
}

export type CodexUserInputQuestion = {
  id: string
  header: string
  question: string
  isOther: boolean
  isSecret: boolean
  options: Array<{ label: string; description: string }> | null
}

export type CodexUserInputRequest = {
  id: number | string
  threadID: string
  turnID: string
  itemID: string
  questions: CodexUserInputQuestion[]
  autoResolutionMs: number | null
}

const disconnected: CodexRuntimeStatus = { state: "idle" }

type CodexState = {
  status: CodexRuntimeStatus
  threads: CodexThread[]
  models: CodexRuntimeModel[]
  events: SequencedEvent[]
  approvals: PendingApproval[]
  userInputs: CodexUserInputRequest[]
  activeTurns: Record<string, string | null>
  loading: boolean
  error?: string
}

export const { use: useCodex, provider: CodexProvider } = createSimpleContext({
  name: "Codex",
  gate: false,
  init: () => {
    const platform = usePlatform()
    const [store, setStore] = createStore<CodexState>({
      status: disconnected,
      threads: [],
      models: [],
      events: [],
      approvals: [],
      userInputs: [],
      activeTurns: {},
      loading: false,
      error: undefined,
    })
    let sequence = 0
    let unsubscribe: (() => void) | undefined

    const connected = createMemo(() => store.status.state === "ready")
    const markActive = (threadID: string, turnID?: string) => {
      setStore("activeTurns", threadID, turnID ?? null)
    }
    const clearActive = (threadID: string) => {
      setStore(
        "activeTurns",
        produce((activeTurns) => {
          delete activeTurns[threadID]
        }),
      )
    }
    const refresh = async (searchTerm?: string) => {
      if (!platform.codex) return
      setStore("loading", true)
      setStore("error", undefined)
      const result = await platform.codex
        .listThreads({ limit: 100, searchTerm })
        .then((value) => value as { data?: CodexThread[] })
        .catch((error) => {
          setStore("error", error instanceof Error ? error.message : String(error))
          return undefined
        })
      if (result?.data) setStore("threads", reconcile(result.data))
      setStore("loading", false)
    }
    const refreshModels = async () => {
      if (!platform.codex) return
      const result = (await platform.codex.listModels()) as { data?: CodexRuntimeModel[] }
      if (result.data) setStore("models", reconcile(result.data))
    }

    const record = (event: CodexRuntimeEvent) => {
      if (event.type === "status") {
        setStore("status", reconcile(event.status))
        return
      }

      if (event.type === "notification") {
        const threadID = eventThreadID(event.message)
        if (event.message.method === "turn/started" && threadID) {
          const turn = asRecord(asRecord(event.message.params)?.turn)
          markActive(threadID, typeof turn?.id === "string" ? turn.id : undefined)
        }
        if (event.message.method === "turn/completed" && threadID) clearActive(threadID)
      }

      setStore(
        "events",
        produce((events) => {
          events.push({ sequence: ++sequence, event })
          if (events.length > 200) events.splice(0, events.length - 200)
        }),
      )

      if (event.type === "request") {
        if (event.message.method === "item/tool/requestUserInput") {
          const request = parseUserInputRequest(event.message)
          if (!request) {
            setStore("error", "Codex sent an invalid user-input request.")
            return
          }
          setStore(
            "userInputs",
            produce((requests) => {
              const existing = requests.findIndex((item) => item.id === request.id)
              if (existing >= 0) requests[existing] = request
              else requests.push(request)
            }),
          )
          return
        }
        if (!isApprovalRequest(event.message.method)) {
          setStore("error", `Codex requested an unsupported interaction: ${event.message.method}`)
          return
        }
        const params =
          event.message.params && typeof event.message.params === "object" && !Array.isArray(event.message.params)
            ? (event.message.params as Record<string, unknown>)
            : {}
        setStore(
          "approvals",
          produce((approvals) => {
            approvals.push({ id: event.message.id, method: event.message.method, params })
          }),
        )
        return
      }

      if (
        event.message.method === "thread/started" ||
        event.message.method === "thread/status/changed" ||
        event.message.method === "thread/name/updated" ||
        event.message.method === "turn/completed"
      ) {
        void refresh()
      }

      if (event.message.method !== "serverRequest/resolved") return
      const params = asRecord(event.message.params)
      const requestID = params?.requestId
      if (typeof requestID !== "number" && typeof requestID !== "string") return
      setStore("approvals", (approvals) => approvals.filter((approval) => approval.id !== requestID))
      setStore("userInputs", (requests) => requests.filter((request) => request.id !== requestID))
    }

    onMount(() => {
      if (!platform.codex) {
        setStore("status", {
          state: "unavailable",
          message: "The official Codex runtime is available in the desktop app.",
        })
        return
      }

      void platform.codex
        .subscribe(record)
        .then((dispose) => {
          unsubscribe = dispose
          return platform.codex?.connect()
        })
        .then((status) => {
          if (status) setStore("status", reconcile(status))
          if (status?.state === "ready") return Promise.all([refresh(), refreshModels()])
        })
        .catch((error) => {
          setStore("status", {
            state: "error",
            message: error instanceof Error ? error.message : String(error),
          })
        })
    })

    onCleanup(() => unsubscribe?.())

    return {
      status: createMemo(() => store.status),
      connected,
      threads: createMemo(() => store.threads),
      models: createMemo(() => store.models),
      events: createMemo(() => store.events),
      approvals: createMemo(() => store.approvals),
      userInputs: createMemo(() => store.userInputs),
      activeTurn(threadID: string) {
        return store.activeTurns[threadID]
      },
      markActive,
      clearActive,
      loading: createMemo(() => store.loading),
      error: createMemo(() => store.error),
      refresh,
      refreshModels,
      async read(threadId: string) {
        if (!platform.codex) throw new Error("Codex runtime is unavailable")
        const result = (await platform.codex.readThread(threadId)) as {
          thread: Omit<CodexThread, "turns"> & { turns?: CodexTurn[] }
        }
        const thread = { ...result.thread, turns: result.thread.turns ?? [] }
        const active = thread.turns.findLast((turn) => turn.status === "inProgress")
        if (active) markActive(threadId, active.id)
        return thread
      },
      async start(cwd?: string, selection?: CodexModelSelection) {
        if (!platform.codex) throw new Error("Codex runtime is unavailable")
        const result = (await platform.codex.startThread(cwd, selection)) as { thread: CodexThread }
        return result.thread
      },
      async resume(threadId: string, selection?: CodexModelSelection) {
        if (!platform.codex) throw new Error("Codex runtime is unavailable")
        const result = (await platform.codex.resumeThread(threadId, selection)) as { thread: CodexThread }
        return result.thread
      },
      async turn(
        threadId: string,
        input: CodexTurnInput[],
        cwd?: string,
        selection?: CodexModelSelection,
      ) {
        if (!platform.codex) throw new Error("Codex runtime is unavailable")
        markActive(threadId)
        const result = (await platform.codex.startTurn(threadId, input, cwd, selection).catch((error) => {
          clearActive(threadId)
          throw error
        })) as { turn: CodexTurn }
        markActive(threadId, result.turn.id)
        return result
      },
      async interrupt(threadId: string, turnId: string) {
        if (!platform.codex) throw new Error("Codex runtime is unavailable")
        return platform.codex.interruptTurn(threadId, turnId)
      },
      async respond(id: number | string, decision: "accept" | "acceptForSession" | "decline" | "cancel") {
        if (!platform.codex) throw new Error("Codex runtime is unavailable")
        await platform.codex.respondApproval(id, decision)
        setStore("approvals", (approvals) => approvals.filter((approval) => approval.id !== id))
      },
      async respondUserInput(id: number | string, answers: Record<string, string[]>) {
        if (!platform.codex) throw new Error("Codex runtime is unavailable")
        await platform.codex.respondUserInput(id, answers)
        setStore("userInputs", (requests) => requests.filter((request) => request.id !== id))
      },
    }
  },
})

function asRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  return value as Record<string, unknown>
}

export function eventThreadID(message: CodexRpcMessage) {
  const params = asRecord(message.params)
  return typeof params?.threadId === "string" ? params.threadId : undefined
}

function isApprovalRequest(method: string) {
  return method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval"
}

function parseUserInputRequest(
  message: CodexRpcMessage & { id: number | string; method: string },
): CodexUserInputRequest | undefined {
  const params = asRecord(message.params)
  if (
    typeof params?.threadId !== "string" ||
    typeof params.turnId !== "string" ||
    typeof params.itemId !== "string" ||
    !Array.isArray(params.questions)
  ) {
    return
  }
  const questions = params.questions.flatMap((value) => {
    const question = asRecord(value)
    if (
      typeof question?.id !== "string" ||
      typeof question.header !== "string" ||
      typeof question.question !== "string"
    ) {
      return []
    }
    const options = Array.isArray(question.options)
      ? question.options.flatMap((value) => {
          const option = asRecord(value)
          if (typeof option?.label !== "string" || typeof option.description !== "string") return []
          return [{ label: option.label, description: option.description }]
        })
      : null
    return [
      {
        id: question.id,
        header: question.header,
        question: question.question,
        isOther: question.isOther === true,
        isSecret: question.isSecret === true,
        options,
      },
    ]
  })
  if (questions.length === 0) return
  return {
    id: message.id,
    threadID: params.threadId,
    turnID: params.turnId,
    itemID: params.itemId,
    questions,
    autoResolutionMs: typeof params.autoResolutionMs === "number" ? params.autoResolutionMs : null,
  }
}
