import type {
  AssistantMessage,
  Message,
  Part,
  Session,
  SessionStatus,
  ToolPart,
  UserMessage,
} from "@opencode-ai/sdk/v2"
import type { CodexRuntimeModel } from "./types"
import type { CodexThread, CodexThreadItem, CodexTurn } from "./context"

export type CodexSessionProjection = {
  session?: Session
  status: SessionStatus
  messages: Message[]
  userMessages: UserMessage[]
  data: {
    session: Session[]
    session_status: Record<string, SessionStatus>
    session_diff: Record<string, []>
    message: Record<string, Message[]>
    part: Record<string, Part[]>
  }
}

export function projectCodexSession(input: {
  thread?: CodexThread
  directory: string
  modelID?: string
  effort?: string
  models: CodexRuntimeModel[]
  sending: boolean
  stream?: string
}): CodexSessionProjection {
  const thread = input.thread
  const status: SessionStatus = input.sending ? { type: "busy" } : { type: "idle" }
  if (!thread) {
    return {
      status,
      messages: [],
      userMessages: [],
      data: {
        session: [],
        session_status: {},
        session_diff: {},
        message: {},
        part: {},
      },
    }
  }

  const modelID = input.modelID ?? input.models.find((model) => model.isDefault)?.model ?? "codex"
  const providerID = "openai"
  const created = milliseconds(thread.createdAt)
  const updated = milliseconds(thread.updatedAt)
  const session: Session = {
    id: thread.id,
    slug: thread.id,
    projectID: thread.cwd,
    directory: thread.cwd || input.directory,
    title: thread.name || thread.preview || "New task",
    version: "codex",
    agent: "build",
    model: {
      id: modelID,
      providerID,
      variant: input.effort,
    },
    time: { created, updated },
  }

  const messages: Message[] = []
  const parts: Record<string, Part[]> = {}
  thread.turns.forEach((turn, turnIndex) => {
    const projected = projectTurn({
      thread,
      turn,
      turnIndex,
      modelID,
      providerID,
      effort: input.effort,
      sending: input.sending && turnIndex === thread.turns.length - 1,
      stream: turnIndex === thread.turns.length - 1 ? input.stream : undefined,
    })
    messages.push(...projected.messages)
    Object.assign(parts, projected.parts)
  })

  const userMessages = messages.filter((message): message is UserMessage => message.role === "user")
  return {
    session,
    status,
    messages,
    userMessages,
    data: {
      session: [session],
      session_status: { [thread.id]: status },
      session_diff: { [thread.id]: [] },
      message: { [thread.id]: messages },
      part: parts,
    },
  }
}

function projectTurn(input: {
  thread: CodexThread
  turn: CodexTurn
  turnIndex: number
  modelID: string
  providerID: string
  effort?: string
  sending: boolean
  stream?: string
}) {
  const prefix = `codex_${String(input.turnIndex).padStart(6, "0")}_${safeID(input.turn.id)}`
  const userID = `${prefix}_0_user`
  const assistantID = `${prefix}_1_assistant`
  const turnTime = milliseconds(input.thread.createdAt) + input.turnIndex * 2
  const userItems = input.turn.items.filter((item) => item.type === "userMessage")
  const assistantItems = input.turn.items.filter((item) => item.type !== "userMessage")
  const userParts = userItems.flatMap((item, index) => userItemParts(item, input.thread.id, userID, index))
  const fallbackText = userItems.map(userText).filter(Boolean).join("\n")
  if (userParts.length === 0 && fallbackText) {
    userParts.push(textPart(input.thread.id, userID, `${userID}_text`, fallbackText))
  }

  const user: UserMessage = {
    id: userID,
    sessionID: input.thread.id,
    role: "user",
    time: { created: turnTime },
    agent: "build",
    model: {
      providerID: input.providerID,
      modelID: input.modelID,
      variant: input.effort,
    },
  }

  const assistantParts = assistantItems.flatMap((item, index) =>
    assistantItemParts({
      item,
      itemIndex: index,
      sessionID: input.thread.id,
      messageID: assistantID,
      time: turnTime + 1,
      turnStatus: input.turn.status,
    }),
  )
  if (input.stream?.trim()) {
    assistantParts.push(textPart(input.thread.id, assistantID, `${assistantID}_stream`, input.stream, turnTime + 1))
  }

  const error = assistantError(input.turn)
  const assistant: AssistantMessage = {
    id: assistantID,
    sessionID: input.thread.id,
    role: "assistant",
    time: {
      created: turnTime + 1,
      completed: input.sending ? undefined : turnTime + 2,
    },
    parentID: userID,
    modelID: input.modelID,
    providerID: input.providerID,
    variant: input.effort,
    mode: "build",
    agent: "build",
    path: {
      cwd: input.thread.cwd,
      root: input.thread.cwd,
    },
    cost: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    error,
  }

  return {
    messages: [user, assistant] satisfies Message[],
    parts: {
      [userID]: userParts,
      [assistantID]: assistantParts,
    } satisfies Record<string, Part[]>,
  }
}

function userItemParts(item: CodexThreadItem, sessionID: string, messageID: string, itemIndex: number): Part[] {
  const content = Array.isArray(item.content) ? item.content : []
  return content.flatMap((value, contentIndex) => {
    if (typeof value === "string") {
      return value.trim()
        ? [textPart(sessionID, messageID, `${messageID}_${itemIndex}_${contentIndex}`, value)]
        : []
    }
    if (value.type === "text" && value.text?.trim()) {
      return [textPart(sessionID, messageID, `${messageID}_${itemIndex}_${contentIndex}`, value.text)]
    }
    return []
  })
}

function assistantItemParts(input: {
  item: CodexThreadItem
  itemIndex: number
  sessionID: string
  messageID: string
  time: number
  turnStatus: string
}): Part[] {
  const id = `${input.messageID}_${String(input.itemIndex).padStart(4, "0")}_${safeID(input.item.id ?? input.item.type)}`
  if (input.item.type === "agentMessage" && input.item.text?.trim()) {
    return [textPart(input.sessionID, input.messageID, id, input.item.text, input.time)]
  }
  if (input.item.type === "plan" && input.item.text?.trim()) {
    return [textPart(input.sessionID, input.messageID, id, `## Plan\n\n${input.item.text}`, input.time)]
  }
  if (input.item.type === "reasoning") {
    const text = reasoningText(input.item)
    if (!text) return []
    return [
      {
        id,
        sessionID: input.sessionID,
        messageID: input.messageID,
        type: "reasoning",
        text,
        time: { start: input.time, end: toolFinished(input.item, input.turnStatus) ? input.time + 1 : undefined },
      },
    ]
  }
  if (input.item.type === "commandExecution") {
    return [
      toolPart({
        id,
        sessionID: input.sessionID,
        messageID: input.messageID,
        callID: input.item.id ?? id,
        tool: "bash",
        input: {
          command: input.item.command ?? "",
          description: input.item.command ?? "",
        },
        output: input.item.aggregatedOutput ?? "",
        title: input.item.command || "Shell",
        status: input.item.status,
        turnStatus: input.turnStatus,
        time: input.time,
      }),
    ]
  }
  if (input.item.type === "fileChange") {
    const files = (input.item.changes ?? []).flatMap((change) =>
      change.path ? [{ filePath: change.path, type: change.kind ?? "update" }] : [],
    )
    return [
      toolPart({
        id,
        sessionID: input.sessionID,
        messageID: input.messageID,
        callID: input.item.id ?? id,
        tool: "file_change",
        input: { files },
        output: files.map((file) => file.filePath).join("\n"),
        title: files.length === 1 ? `Changed ${files[0]?.filePath}` : `Changed ${files.length} files`,
        status: input.item.status,
        turnStatus: input.turnStatus,
        time: input.time,
        metadata: { files },
      }),
    ]
  }
  if (toolItem(input.item)) {
    const tool = toolName(input.item)
    return [
      toolPart({
        id,
        sessionID: input.sessionID,
        messageID: input.messageID,
        callID: input.item.id ?? id,
        tool,
        input: itemInput(input.item),
        output: itemOutput(input.item),
        title: toolLabel(input.item),
        status: input.item.status,
        turnStatus: input.turnStatus,
        time: input.time,
      }),
    ]
  }
  return []
}

function toolPart(input: {
  id: string
  sessionID: string
  messageID: string
  callID: string
  tool: string
  input: Record<string, unknown>
  output: string
  title: string
  status?: string
  turnStatus: string
  time: number
  metadata?: Record<string, unknown>
}): ToolPart {
  const done = toolFinished({ status: input.status }, input.turnStatus)
  const failed = statusName(input.status) === "failed" || statusName(input.status) === "error"
  return {
    id: input.id,
    sessionID: input.sessionID,
    messageID: input.messageID,
    type: "tool",
    callID: input.callID,
    tool: input.tool,
    state: failed
      ? {
          status: "error",
          input: input.input,
          error: input.output || `${input.title} failed`,
          metadata: input.metadata,
          time: { start: input.time, end: input.time + 1 },
        }
      : done
        ? {
            status: "completed",
            input: input.input,
            output: input.output,
            title: input.title,
            metadata: input.metadata ?? {},
            time: { start: input.time, end: input.time + 1 },
          }
        : {
            status: "running",
            input: input.input,
            title: input.title,
            metadata: input.metadata,
            time: { start: input.time },
          },
  }
}

function textPart(sessionID: string, messageID: string, id: string, text: string, time?: number): Part {
  return {
    id,
    sessionID,
    messageID,
    type: "text",
    text,
    time: time === undefined ? undefined : { start: time, end: time + 1 },
  }
}

function assistantError(turn: CodexTurn): AssistantMessage["error"] {
  const message = turn.error?.message
  if (message) return { name: "UnknownError", data: { message } }
  const status = statusName(turn.status)
  if (status === "interrupted" || status === "cancelled" || status === "canceled") {
    return { name: "MessageAbortedError", data: { message: "Interrupted" } }
  }
  if (status === "failed" || status === "error") {
    return { name: "UnknownError", data: { message: "Codex turn failed" } }
  }
  return undefined
}

function userText(item: CodexThreadItem) {
  if (item.type !== "userMessage") return ""
  return (Array.isArray(item.content) ? item.content : [])
    .flatMap((content) =>
      typeof content !== "string" && content.type === "text" && content.text ? [content.text] : [],
    )
    .join("\n")
}

function reasoningText(item: CodexThreadItem) {
  return [
    ...(item.summary ?? []),
    ...(Array.isArray(item.content) ? item.content : []).filter((content): content is string => typeof content === "string"),
  ]
    .join("\n")
    .trim()
}

function toolItem(item: CodexThreadItem) {
  return ["mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "subAgentActivity", "webSearch"].includes(item.type)
}

function toolName(item: CodexThreadItem) {
  if (item.type === "webSearch") return "websearch"
  if (item.type === "subAgentActivity" || item.type === "collabAgentToolCall") return "task"
  return typeof item.tool === "string" && item.tool ? item.tool : item.type
}

function toolLabel(item: CodexThreadItem) {
  if (typeof item.tool === "string" && item.tool) return item.tool
  if (item.type === "webSearch") return "Web search"
  if (item.type === "subAgentActivity" || item.type === "collabAgentToolCall") return "Sub-agent activity"
  return item.type
}

function itemInput(item: CodexThreadItem) {
  const input = item.input
  return input && typeof input === "object" && !Array.isArray(input)
    ? Object.fromEntries(Object.entries(input))
    : {}
}

function itemOutput(item: CodexThreadItem) {
  if (typeof item.output === "string") return item.output
  if (typeof item.result === "string") return item.result
  if (typeof item.aggregatedOutput === "string") return item.aggregatedOutput
  return ""
}

function toolFinished(item: Pick<CodexThreadItem, "status">, turnStatus: string) {
  const itemStatus = statusName(item.status)
  if (["completed", "failed", "error", "interrupted", "cancelled", "canceled"].includes(itemStatus)) return true
  return !["inprogress", "running"].includes(statusName(turnStatus))
}

function statusName(value: unknown) {
  return typeof value === "string" ? value.replaceAll("_", "").replaceAll("-", "").toLowerCase() : ""
}

function safeID(value: string) {
  return value.replaceAll(/[^a-zA-Z0-9_-]/g, "_")
}

function milliseconds(value: number) {
  return value < 10_000_000_000 ? value * 1_000 : value
}
