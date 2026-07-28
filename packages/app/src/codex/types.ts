export type CodexRuntimeStatus =
  | { state: "idle" }
  | { state: "starting" }
  | { state: "ready"; binary: string; version: string }
  | { state: "stopped" }
  | { state: "unavailable"; message: string }
  | { state: "error"; message: string; binary?: string; version?: string }

export type CodexRpcError = {
  code: number
  message: string
  data?: unknown
}

export type CodexRpcMessage = {
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: CodexRpcError
}

export type CodexRuntimeEvent =
  | { type: "status"; status: CodexRuntimeStatus }
  | { type: "notification"; message: CodexRpcMessage & { method: string } }
  | { type: "request"; message: CodexRpcMessage & { id: number | string; method: string } }

export type CodexRuntimePlatform = {
  status(): Promise<CodexRuntimeStatus>
  connect(): Promise<CodexRuntimeStatus>
  listThreads(params?: { cursor?: string; limit?: number; searchTerm?: string }): Promise<unknown>
  readThread(threadId: string): Promise<unknown>
  startThread(cwd?: string): Promise<unknown>
  resumeThread(threadId: string): Promise<unknown>
  startTurn(threadId: string, text: string, cwd?: string): Promise<unknown>
  interruptTurn(threadId: string, turnId: string): Promise<unknown>
  respondApproval(id: number | string, decision: "accept" | "acceptForSession" | "decline" | "cancel"): Promise<void>
  respondUserInput(id: number | string, answers: Record<string, string[]>): Promise<void>
  stop(): Promise<void>
  subscribe(callback: (event: CodexRuntimeEvent) => void): Promise<() => void>
}
