import { describe, expect, test } from "bun:test"
import type { CodexThread } from "./context"
import { projectCodexSession } from "./session-adapter"

const thread: CodexThread = {
  id: "thread_1",
  name: "Reuse the stock session UI",
  preview: "Reuse OpenCode",
  cwd: "/workspace",
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
  recencyAt: null,
  status: {},
  gitInfo: { branch: "dev" },
  turns: [
    {
      id: "turn_1",
      status: "completed",
      error: null,
      items: [
        {
          id: "user_1",
          type: "userMessage",
          content: [{ type: "text", text: "Use the existing components." }],
        },
        {
          id: "reasoning_1",
          type: "reasoning",
          summary: ["Inspecting the stock boundary"],
        },
        {
          id: "command_1",
          type: "commandExecution",
          command: "bun run typecheck",
          status: "completed",
          aggregatedOutput: "ok",
        },
        {
          id: "files_1",
          type: "fileChange",
          status: "completed",
          changes: [{ path: "src/session.tsx", kind: "update" }],
        },
        {
          id: "agent_1",
          type: "agentMessage",
          text: "Done.",
        },
      ],
    },
  ],
}

const model = {
  id: "gpt-5.6-sol",
  model: "gpt-5.6-sol",
  displayName: "GPT-5.6-Sol",
  description: "",
  hidden: false,
  supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }],
  defaultReasoningEffort: "low",
  inputModalities: ["text", "image"] as Array<"text" | "image">,
  isDefault: true,
}

describe("projectCodexSession", () => {
  test("projects Codex turns into stock OpenCode messages and parts", () => {
    const result = projectCodexSession({
      thread,
      directory: thread.cwd,
      models: [model],
      modelID: model.model,
      effort: "low",
      sending: false,
    })

    expect(result.session).toMatchObject({
      id: thread.id,
      directory: thread.cwd,
      title: thread.name,
      model: { id: model.model, providerID: "openai", variant: "low" },
    })
    expect(result.messages.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(result.userMessages).toHaveLength(1)
    expect(result.status).toEqual({ type: "idle" })

    const user = result.userMessages[0]
    expect(result.data.part[user.id]).toMatchObject([
      { type: "text", text: "Use the existing components." },
    ])

    const assistant = result.messages.find((message) => message.role === "assistant")!
    expect(result.data.part[assistant.id]?.map((part) => part.type)).toEqual([
      "reasoning",
      "tool",
      "tool",
      "text",
    ])
    expect(
      result.data.part[assistant.id]
        ?.filter((part) => part.type === "tool")
        .map((part) => part.tool),
    ).toEqual(["bash", "file_change"])
  })

  test("uses stable IDs and projects streaming state", () => {
    const first = projectCodexSession({
      thread,
      directory: thread.cwd,
      models: [model],
      sending: true,
      stream: "Still working…",
    })
    const second = projectCodexSession({
      thread,
      directory: thread.cwd,
      models: [model],
      sending: true,
      stream: "Still working…",
    })

    expect(first.messages.map((message) => message.id)).toEqual(second.messages.map((message) => message.id))
    expect(first.status).toEqual({ type: "busy" })
    const assistant = first.messages.find((message) => message.role === "assistant")!
    expect(first.data.part[assistant.id]?.at(-1)).toMatchObject({
      type: "text",
      text: "Still working…",
    })
  })

  test("projects interrupted and failed turns into stock assistant errors", () => {
    const interrupted = projectCodexSession({
      thread: {
        ...thread,
        turns: [{ ...thread.turns[0], status: "interrupted" }],
      },
      directory: thread.cwd,
      models: [model],
      sending: false,
    })
    const failed = projectCodexSession({
      thread: {
        ...thread,
        turns: [{ ...thread.turns[0], status: "failed", error: { message: "boom" } }],
      },
      directory: thread.cwd,
      models: [model],
      sending: false,
    })

    expect(interrupted.messages.find((message) => message.role === "assistant")).toMatchObject({
      error: { name: "MessageAbortedError" },
    })
    expect(failed.messages.find((message) => message.role === "assistant")).toMatchObject({
      error: { name: "UnknownError", data: { message: "boom" } },
    })
  })
})
