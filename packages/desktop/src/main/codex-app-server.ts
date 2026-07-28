import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { access } from "node:fs/promises"
import { createInterface } from "node:readline"
import type { CodexRpcMessage, CodexRuntimeEvent, CodexRuntimeStatus } from "@opencode-ai/app/codex/types"

type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

type ServerRequestMessage = CodexRpcMessage & {
  id: number | string
  method: string
}

type Logger = {
  log(message: string, metadata?: unknown): void
  warn(message: string, metadata?: unknown): void
  error(message: string, metadata?: unknown): void
}

type Options = {
  env?: () => NodeJS.ProcessEnv
  candidates?: string[]
  logger?: Logger
}

const APP_SERVER_ARGS = ["app-server", "--stdio"]
const REQUEST_TIMEOUT_MS = 30_000
const APPROVAL_METHODS = new Set(["item/commandExecution/requestApproval", "item/fileChange/requestApproval"])
const USER_INPUT_METHOD = "item/tool/requestUserInput"

export function createCodexAppServer(options: Options = {}) {
  const listeners = new Set<(event: CodexRuntimeEvent) => void>()
  const pending = new Map<number, PendingRequest>()
  const serverRequests = new Map<number | string, ServerRequestMessage>()
  const expectedExits = new WeakSet<ChildProcessWithoutNullStreams>()
  const logger = options.logger
  let status: CodexRuntimeStatus = { state: "idle" }
  let child: ChildProcessWithoutNullStreams | undefined
  let startPromise: Promise<CodexRuntimeStatus> | undefined
  let stopPromise: Promise<void> | undefined
  let requestID = 0
  let startGeneration = 0

  const emit = (event: CodexRuntimeEvent) => listeners.forEach((listener) => listener(event))
  const setStatus = (next: CodexRuntimeStatus) => {
    status = next
    emit({ type: "status", status: next })
  }

  const write = (message: CodexRpcMessage, onComplete?: (error?: Error) => void) => {
    const active = child
    if (!active?.stdin.writable) throw new Error("Codex app-server is not connected")
    active.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
      onComplete?.(error ?? undefined)
    })
  }

  const writeAsync = (message: CodexRpcMessage) =>
    new Promise<void>((resolve, reject) => {
      try {
        write(message, (error) => {
          if (error) reject(error)
          else resolve()
        })
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })

  const sendRequest = <T>(method: string, params?: unknown) =>
    new Promise<T>((resolve, reject) => {
      const id = ++requestID
      const timeout = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`Codex app-server request timed out: ${method}`))
      }, REQUEST_TIMEOUT_MS)
      timeout.unref()
      pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timeout,
      })
      try {
        write({ id, method, params: params ?? {} }, (error) => {
          if (!error) return
          const request = pending.get(id)
          if (!request) return
          clearTimeout(request.timeout)
          pending.delete(id)
          request.reject(error)
        })
      } catch (error) {
        clearTimeout(timeout)
        pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })

  const rejectPending = (message: string) => {
    pending.forEach((request) => {
      clearTimeout(request.timeout)
      request.reject(new Error(message))
    })
    pending.clear()
  }

  const onMessage = (message: CodexRpcMessage) => {
    if (typeof message.id === "number" && !message.method) {
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id)
      clearTimeout(request.timeout)
      if (message.error) {
        request.reject(new Error(message.error.message))
        return
      }
      request.resolve(message.result)
      return
    }

    if (!message.method) return
    if (message.id !== undefined) {
      if (!isSupportedServerRequest(message.method)) {
        const error = {
          code: -32601,
          message: `Unsupported Codex server request: ${message.method}`,
        }
        logger?.warn(error.message)
        write({ id: message.id, error })
        emit({
          type: "request",
          message: { ...message, id: message.id, method: message.method },
        })
        return
      }
      const request = { ...message, id: message.id, method: message.method }
      serverRequests.set(message.id, request)
      emit({
        type: "request",
        message: request,
      })
      return
    }
    if (message.method === "serverRequest/resolved") {
      const params =
        message.params && typeof message.params === "object" && !Array.isArray(message.params)
          ? (message.params as Record<string, unknown>)
          : undefined
      const id = params?.requestId
      if (typeof id === "string" || typeof id === "number") serverRequests.delete(id)
    }
    emit({ type: "notification", message: { ...message, method: message.method } })
  }

  const attach = (spawned: ChildProcessWithoutNullStreams, runtime: { binary: string; version: string }) => {
    child = spawned
    const active = spawned
    const lines = createInterface({ input: spawned.stdout })
    lines.on("line", (line) => {
      const message = parseMessage(line)
      if (!message) {
        logger?.error("malformed Codex app-server output", { line: line.slice(0, 4_000) })
        active.kill("SIGTERM")
        return
      }
      onMessage(message)
    })
    spawned.stderr.on("data", (chunk) =>
      logger?.warn("Codex app-server stderr", { message: chunk.toString().trim().slice(0, 4_000) }),
    )
    spawned.stdin.on("error", (error) => {
      if (!processIs(active)) return
      rejectPending(error.message)
      if (expectedExits.has(active)) return
      logger?.error("Codex app-server stdin failed", { message: error.message })
      active.kill("SIGTERM")
    })
    spawned.once("error", (error) => {
      rejectPending(error.message)
      setStatus({ state: "error", message: error.message, ...runtime })
    })
    spawned.once("exit", (code, signal) => {
      if (processIs(active)) child = undefined
      lines.close()
      rejectPending(`Codex app-server exited (${code ?? signal ?? "unknown"})`)
      serverRequests.clear()
      if (expectedExits.has(active)) {
        setStatus({ state: "stopped" })
        return
      }
      setStatus({
        state: "error",
        message: `Codex app-server exited unexpectedly (${code ?? signal ?? "unknown"})`,
        ...runtime,
      })
    })
  }

  const start = async () => {
    if (status.state === "ready") return status
    if (startPromise) return startPromise

    startPromise = (async () => {
      const generation = ++startGeneration
      setStatus({ state: "starting" })
      const env = { ...process.env, ...options.env?.() }
      const runtime = await findRuntime(options.candidates ?? runtimeCandidates(env), env)
      if (generation !== startGeneration) {
        const stopped = { state: "stopped" as const }
        setStatus(stopped)
        return stopped
      }
      if (!runtime) {
        const unavailable = {
          state: "unavailable" as const,
          message:
            "Codex CLI was not found. Install Codex, set OPENCODE_CODEX_BINARY, or install the ChatGPT desktop app.",
        }
        setStatus(unavailable)
        return unavailable
      }

      logger?.log("spawning Codex app-server", runtime)
      const child = spawn(runtime.binary, APP_SERVER_ARGS, {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      })
      attach(child, runtime)
      await sendRequest("initialize", {
        clientInfo: {
          name: "opencode_arc",
          title: "OpenCode Arc",
          version: "0.1.0",
        },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
        },
      })
      if (generation !== startGeneration) {
        await stop()
        return { state: "stopped" as const }
      }
      write({ method: "initialized" })
      const ready = { state: "ready" as const, ...runtime }
      setStatus(ready)
      return ready
    })()
      .catch(async (error) => {
        if (status.state === "stopped") return status
        const message = error instanceof Error ? error.message : String(error)
        const failed = { state: "error" as const, message }
        await stop()
        setStatus(failed)
        return failed
      })
      .finally(() => {
        startPromise = undefined
      })

    return startPromise
  }

  const stop = async () => {
    startGeneration++
    if (stopPromise) return stopPromise
    const active = child
    if (!active) {
      if (status.state !== "idle" && status.state !== "unavailable") setStatus({ state: "stopped" })
      return
    }

    stopPromise = (async () => {
      expectedExits.add(active)
      const exited = new Promise<void>((resolve) => active.once("exit", () => resolve()))
      active.stdin.end()
      active.kill("SIGTERM")
      const graceful = await Promise.race([
        exited.then(() => true),
        new Promise<false>((resolve) => {
          const timeout = setTimeout(() => resolve(false), 2_000)
          timeout.unref()
        }),
      ])
      if (!graceful && processIs(active)) {
        active.kill("SIGKILL")
        await exited
      }
      rejectPending("Codex app-server stopped")
      serverRequests.clear()
    })().finally(() => {
      stopPromise = undefined
    })
    return stopPromise
  }

  return {
    status: () => status,
    start,
    stop,
    async request<T>(method: string, params?: unknown) {
      const connected = await start()
      if (connected.state !== "ready") throw new Error(statusMessage(connected))
      return sendRequest<T>(method, params)
    },
    async respondApproval(id: number | string, decision: "accept" | "acceptForSession" | "decline" | "cancel") {
      const connected = await start()
      if (connected.state !== "ready") throw new Error(statusMessage(connected))
      if (!approvalDecisions.has(decision)) throw new Error("Invalid Codex approval decision")
      const request = serverRequests.get(id)
      if (!request || !isApprovalMethod(request.method)) {
        throw new Error("Codex approval request is no longer pending")
      }
      await writeAsync({ id, result: { decision } })
      serverRequests.delete(id)
    },
    async respondUserInput(id: number | string, answers: Record<string, string[]>) {
      const connected = await start()
      if (connected.state !== "ready") throw new Error(statusMessage(connected))
      const request = serverRequests.get(id)
      if (!request || request.method !== USER_INPUT_METHOD) {
        throw new Error("Codex user-input request is no longer pending")
      }
      await writeAsync({
        id,
        result: formatUserInputResponse(answers),
      })
      serverRequests.delete(id)
    },
    subscribe(listener: (event: CodexRuntimeEvent) => void) {
      listeners.add(listener)
      listener({ type: "status", status })
      serverRequests.forEach((message) => listener({ type: "request", message }))
      return () => listeners.delete(listener)
    },
  }

  function processIs(target: ChildProcessWithoutNullStreams) {
    return child === target
  }
}

const approvalDecisions = new Set(["accept", "acceptForSession", "decline", "cancel"])

export function isApprovalMethod(method: string) {
  return APPROVAL_METHODS.has(method)
}

export function isSupportedServerRequest(method: string) {
  return isApprovalMethod(method) || method === USER_INPUT_METHOD
}

export function formatUserInputResponse(answers: Record<string, string[]>) {
  return {
    answers: Object.fromEntries(
      Object.entries(answers).map(([questionID, values]) => [questionID, { answers: values }]),
    ),
  }
}

export function parseMessage(line: string): CodexRpcMessage | undefined {
  try {
    const value = JSON.parse(line) as unknown
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    return value as CodexRpcMessage
  } catch {
    return
  }
}

export function runtimeCandidates(env: NodeJS.ProcessEnv = process.env) {
  const configured = [env.OPENCODE_CODEX_BINARY, env.CODEX_BINARY].filter((value): value is string => !!value)
  const applications =
    process.platform === "darwin"
      ? ["/Applications/ChatGPT.app/Contents/Resources/codex", "/Applications/Codex.app/Contents/Resources/codex"]
      : []
  return [...new Set([...configured, ...applications, "codex"])]
}

async function findRuntime(candidates: string[], env: NodeJS.ProcessEnv) {
  for (const binary of candidates) {
    const available = binary.includes("/")
      ? await access(binary).then(
          () => true,
          () => false,
        )
      : true
    if (!available) continue
    const version = await readVersion(binary, env)
    if (version) return { binary, version }
  }
}

function readVersion(binary: string, env: NodeJS.ProcessEnv) {
  return new Promise<string | undefined>((resolve) => {
    execFile(binary, ["--version"], { env, timeout: 5_000 }, (error, stdout) => {
      if (error) {
        resolve(undefined)
        return
      }
      const version = stdout.trim()
      resolve(version || undefined)
    })
  })
}

function statusMessage(status: CodexRuntimeStatus) {
  if (status.state === "unavailable" || status.state === "error") return status.message
  return `Codex app-server is ${status.state}`
}
