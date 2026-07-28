import { describe, expect, test } from "bun:test"
import {
  formatUserInputResponse,
  isApprovalMethod,
  isSupportedServerRequest,
  parseMessage,
  runtimeCandidates,
} from "./codex-app-server"

describe("Codex app-server protocol", () => {
  test("parses responses, notifications, and server requests", () => {
    expect(parseMessage('{"id":1,"result":{"ok":true}}')).toEqual({
      id: 1,
      result: { ok: true },
    })
    expect(parseMessage('{"method":"turn/started","params":{"threadId":"1"}}')).toEqual({
      method: "turn/started",
      params: { threadId: "1" },
    })
    expect(parseMessage('{"id":"approval","method":"item/fileChange/requestApproval","params":{}}')).toEqual({
      id: "approval",
      method: "item/fileChange/requestApproval",
      params: {},
    })
  })

  test("rejects malformed protocol output", () => {
    expect(parseMessage("not json")).toBeUndefined()
    expect(parseMessage("[]")).toBeUndefined()
    expect(parseMessage("null")).toBeUndefined()
  })

  test("keeps runtime candidates unique", () => {
    const candidates = runtimeCandidates({
      OPENCODE_CODEX_BINARY: "/custom/codex",
      CODEX_BINARY: "/custom/codex",
    })
    expect(new Set(candidates).size).toBe(candidates.length)
    expect(candidates[0]).toBe("/custom/codex")
    expect(candidates).toContain("codex")
  })

  test("only exposes supported interactive methods to the renderer", () => {
    expect(isApprovalMethod("item/commandExecution/requestApproval")).toBeTrue()
    expect(isApprovalMethod("item/fileChange/requestApproval")).toBeTrue()
    expect(isApprovalMethod("item/tool/requestUserInput")).toBeFalse()
    expect(isSupportedServerRequest("item/tool/requestUserInput")).toBeTrue()
    expect(isSupportedServerRequest("item/commandExecution/requestApproval")).toBeTrue()
    expect(isApprovalMethod("account/chatgptAuthTokens/refresh")).toBeFalse()
    expect(isSupportedServerRequest("account/chatgptAuthTokens/refresh")).toBeFalse()
  })

  test("formats structured user input for the official protocol", () => {
    expect(formatUserInputResponse({ scope: ["Recommended"], notes: ["Keep the existing API"] })).toEqual({
      answers: {
        scope: { answers: ["Recommended"] },
        notes: { answers: ["Keep the existing API"] },
      },
    })
  })
})
