import { execFile } from "node:child_process"
import { stat } from "node:fs/promises"
import { basename, isAbsolute } from "node:path"
import { app, BrowserWindow, Notification, clipboard, dialog, ipcMain, shell } from "electron"
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron"
import type { DesktopMenuAction } from "@opencode-ai/app/desktop-menu"
import type { CodexModelSelection, CodexTurnInput } from "@opencode-ai/app/codex/types"

import type { FatalRendererError, ServerReadyData, TitlebarTheme } from "../preload/types"
import { runDesktopMenuAction } from "./desktop-menu-actions"
import { setForceFocus } from "./debug"
import { assertAttachmentBudget, createPickedFileAuthorizations } from "./attachment-picker"
import { getStore, removeStoreFileIfEmpty } from "./store"
import { getPinchZoomEnabled, getWindowID, setPinchZoomEnabled, setTitlebar, updateTitlebar } from "./windows"
import type { UpdaterController } from "./updater-controller"
import { createUpdaterSubscriptions } from "./updater-subscriptions"
import type { createCodexAppServer } from "./codex-app-server"

const pickerFilters = (ext?: string[]) => {
  if (!ext || ext.length === 0) return undefined
  return [{ name: "Files", extensions: ext }]
}

const pickedFiles = createPickedFileAuthorizations()
const CODEX_APPROVAL_POLICY = {
  granular: {
    sandbox_approval: true,
    rules: true,
    skill_approval: false,
    request_permissions: false,
    mcp_elicitations: false,
  },
} as const

type Deps = {
  killSidecar: () => Promise<void> | void
  relaunch: () => void
  awaitInitialization: () => Promise<ServerReadyData>
  consumeInitialDeepLinks: () => Promise<string[]> | string[]
  getDefaultServerUrl: () => Promise<string | null> | string | null
  setDefaultServerUrl: (url: string | null) => Promise<void> | void
  isFirstLaunchOnboardingPending: () => Promise<boolean> | boolean
  finishFirstLaunchOnboarding: (createDefaultProject: boolean) => Promise<string | null> | string | null
  isOldLayoutEligible: () => Promise<boolean> | boolean
  getDisplayBackend: () => Promise<string | null>
  setDisplayBackend: (backend: string | null) => Promise<void> | void
  parseMarkdown: (markdown: string) => Promise<string> | string
  checkAppExists: (appName: string) => Promise<boolean> | boolean
  resolveAppPath: (appName: string) => Promise<string | null>
  updater: UpdaterController
  codex: ReturnType<typeof createCodexAppServer>
  showUpdater: () => Promise<void> | void
  setBackgroundColor: (color: string) => void
  exportDebugLogs: () => Promise<string>
  recordFatalRendererError: (error: FatalRendererError) => Promise<void> | void
}

export function registerIpcHandlers(deps: Deps) {
  const updaterSubscriptions = createUpdaterSubscriptions()
  app.once("will-quit", updaterSubscriptions.clear)

  ipcMain.handle("kill-sidecar", () => deps.killSidecar())
  ipcMain.handle("await-initialization", () => deps.awaitInitialization())
  ipcMain.handle("consume-initial-deep-links", () => deps.consumeInitialDeepLinks())
  ipcMain.handle("get-default-server-url", () => deps.getDefaultServerUrl())
  ipcMain.handle("set-default-server-url", (_event: IpcMainInvokeEvent, url: string | null) =>
    deps.setDefaultServerUrl(url),
  )
  ipcMain.handle("is-first-launch-onboarding-pending", () => deps.isFirstLaunchOnboardingPending())
  ipcMain.handle("finish-first-launch-onboarding", (_event: IpcMainInvokeEvent, createDefaultProject: boolean) =>
    deps.finishFirstLaunchOnboarding(createDefaultProject),
  )
  ipcMain.handle("is-old-layout-eligible", () => deps.isOldLayoutEligible())
  ipcMain.handle("get-display-backend", () => deps.getDisplayBackend())
  ipcMain.handle("set-display-backend", (_event: IpcMainInvokeEvent, backend: string | null) =>
    deps.setDisplayBackend(backend),
  )
  ipcMain.handle("parse-markdown", (_event: IpcMainInvokeEvent, markdown: string) => deps.parseMarkdown(markdown))
  ipcMain.handle("check-app-exists", (_event: IpcMainInvokeEvent, appName: string) => deps.checkAppExists(appName))
  ipcMain.handle("resolve-app-path", (_event: IpcMainInvokeEvent, appName: string) => deps.resolveAppPath(appName))
  ipcMain.handle("updater-subscribe", (event) => {
    const id = event.sender.id
    updaterSubscriptions.set(
      id,
      deps.updater.subscribe((state) => {
        if (event.sender.isDestroyed()) return updaterSubscriptions.delete(id)
        event.sender.send("updater-state", state)
      }),
    )
    event.sender.once("destroyed", () => updaterSubscriptions.delete(id))
  })
  ipcMain.handle("updater-unsubscribe", (event) => updaterSubscriptions.delete(event.sender.id))
  ipcMain.handle("updater-check", () => deps.updater.check())
  ipcMain.handle("updater-install", () => deps.updater.install())
  const codexSubscriptions = new Map<number, () => void>()
  app.once("will-quit", () => {
    codexSubscriptions.forEach((unsubscribe) => unsubscribe())
    codexSubscriptions.clear()
  })
  ipcMain.handle("codex-status", () => deps.codex.status())
  ipcMain.handle("codex-connect", () => deps.codex.start())
  ipcMain.handle(
    "codex-thread-list",
    (
      _event: IpcMainInvokeEvent,
      params?: {
        cursor?: string
        limit?: number
        searchTerm?: string
      },
    ) => {
      const limit = Math.min(Math.max(params?.limit ?? 100, 1), 200)
      return deps.codex.request("thread/list", {
        limit,
        cursor: params?.cursor,
        searchTerm: params?.searchTerm?.slice(0, 500),
      })
    },
  )
  ipcMain.handle("codex-model-list", () =>
    deps.codex.request("model/list", {
      limit: 100,
      includeHidden: false,
    }),
  )
  ipcMain.handle("codex-thread-read", async (_event: IpcMainInvokeEvent, threadId: string) => {
    const id = requireCodexID(threadId)
    return deps.codex.request("thread/read", { threadId: id, includeTurns: true }).catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      if (!message.includes("not materialized yet") && !message.includes("before first user message")) throw error
      return deps.codex.request("thread/read", { threadId: id, includeTurns: false })
    })
  })
  ipcMain.handle(
    "codex-thread-start",
    (_event: IpcMainInvokeEvent, cwd?: string, selection?: CodexModelSelection) => {
      const model = requireCodexModelSelection(selection)
      return deps.codex.request("thread/start", {
        cwd: requireCodexCwd(cwd),
        model: model?.model,
        modelProvider: model?.modelProvider,
        serviceName: "opencode_arc",
        approvalPolicy: CODEX_APPROVAL_POLICY,
      })
    },
  )
  ipcMain.handle(
    "codex-thread-resume",
    (_event: IpcMainInvokeEvent, threadId: string, selection?: CodexModelSelection) => {
      const model = requireCodexModelSelection(selection)
      return deps.codex.request("thread/resume", {
        threadId: requireCodexID(threadId),
        model: model?.model,
        modelProvider: model?.modelProvider,
        approvalPolicy: CODEX_APPROVAL_POLICY,
      })
    },
  )
  ipcMain.handle(
    "codex-turn-start",
    (
      _event: IpcMainInvokeEvent,
      threadId: string,
      input: CodexTurnInput[],
      cwd?: string,
      selection?: CodexModelSelection,
    ) => {
      const model = requireCodexModelSelection(selection)
      return deps.codex.request("turn/start", {
        threadId: requireCodexID(threadId),
        input: requireCodexTurnInput(input),
        cwd: requireCodexCwd(cwd),
        model: model?.model,
        effort: model?.effort,
        approvalPolicy: CODEX_APPROVAL_POLICY,
      })
    },
  )
  ipcMain.handle("codex-turn-interrupt", (_event: IpcMainInvokeEvent, threadId: string, turnId: string) =>
    deps.codex.request("turn/interrupt", { threadId: requireCodexID(threadId), turnId: requireCodexID(turnId) }),
  )
  ipcMain.handle(
    "codex-respond-approval",
    (_event: IpcMainInvokeEvent, id: number | string, decision: "accept" | "acceptForSession" | "decline" | "cancel") =>
      deps.codex.respondApproval(id, decision),
  )
  ipcMain.handle(
    "codex-respond-user-input",
    (_event: IpcMainInvokeEvent, id: number | string, answers: Record<string, string[]>) =>
      deps.codex.respondUserInput(id, requireCodexAnswers(answers)),
  )
  ipcMain.handle("codex-stop", () => deps.codex.stop())
  ipcMain.handle("codex-subscribe", (event) => {
    const id = event.sender.id
    codexSubscriptions.get(id)?.()
    codexSubscriptions.set(
      id,
      deps.codex.subscribe((message) => {
        if (event.sender.isDestroyed()) return codexSubscriptions.delete(id)
        event.sender.send("codex-event", message)
      }),
    )
    event.sender.once("destroyed", () => {
      codexSubscriptions.get(id)?.()
      codexSubscriptions.delete(id)
    })
  })
  ipcMain.handle("codex-unsubscribe", (event) => {
    codexSubscriptions.get(event.sender.id)?.()
    codexSubscriptions.delete(event.sender.id)
  })
  ipcMain.handle("set-background-color", (_event: IpcMainInvokeEvent, color: string) => deps.setBackgroundColor(color))
  ipcMain.handle("export-debug-logs", () => deps.exportDebugLogs())
  ipcMain.handle("set-force-focus", (event: IpcMainInvokeEvent, enabled: boolean) =>
    setForceFocus(event.sender, enabled),
  )
  ipcMain.handle("record-fatal-renderer-error", (_event: IpcMainInvokeEvent, error: FatalRendererError) =>
    deps.recordFatalRendererError(error),
  )
  ipcMain.handle("store-get", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    try {
      const store = getStore(name)
      const value = store.get(key)
      if (value === undefined || value === null) return null
      return typeof value === "string" ? value : JSON.stringify(value)
    } catch {
      return null
    }
  })
  ipcMain.handle("store-set", (_event: IpcMainInvokeEvent, name: string, key: string, value: string) => {
    getStore(name).set(key, value)
  })
  ipcMain.handle("store-delete", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    getStore(name).delete(key)
    void removeStoreFileIfEmpty(name)
  })
  ipcMain.handle("store-clear", (_event: IpcMainInvokeEvent, name: string) => {
    getStore(name).clear()
    void removeStoreFileIfEmpty(name)
  })
  ipcMain.handle("store-keys", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store)
  })
  ipcMain.handle("store-length", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store).length
  })

  ipcMain.handle(
    "open-directory-picker",
    async (_event: IpcMainInvokeEvent, opts?: { multiple?: boolean; title?: string; defaultPath?: string }) => {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", ...(opts?.multiple ? ["multiSelections" as const] : []), "createDirectory"],
        title: opts?.title ?? "Choose a folder",
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      return opts?.multiple ? result.filePaths : result.filePaths[0]
    },
  )

  ipcMain.handle(
    "open-file-picker",
    async (
      event: IpcMainInvokeEvent,
      opts?: { multiple?: boolean; title?: string; defaultPath?: string; extensions?: string[] },
    ) => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile", ...(opts?.multiple ? ["multiSelections" as const] : [])],
        title: opts?.title ?? "Choose a file",
        defaultPath: opts?.defaultPath,
        filters: pickerFilters(opts?.extensions),
      })
      if (result.canceled) return null
      const files = await Promise.all(
        result.filePaths.map(async (filePath) => ({
          path: filePath,
          name: basename(filePath),
          size: (await stat(filePath)).size,
        })),
      )
      assertAttachmentBudget(files)
      const token = pickedFiles.add(event.sender.id, result.filePaths)
      return { token, files }
    },
  )

  ipcMain.handle("read-picked-file", async (event: IpcMainInvokeEvent, token: string, filePath: string) => {
    return pickedFiles.read(event.sender.id, token, filePath)
  })

  ipcMain.handle("release-picked-files", (event: IpcMainInvokeEvent, token: string) => {
    pickedFiles.release(event.sender.id, token)
  })

  ipcMain.handle(
    "save-file-picker",
    async (_event: IpcMainInvokeEvent, opts?: { title?: string; defaultPath?: string }) => {
      const result = await dialog.showSaveDialog({
        title: opts?.title ?? "Save file",
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      return result.filePath ?? null
    },
  )

  ipcMain.on("open-link", (_event: IpcMainEvent, url: string) => {
    void shell.openExternal(url)
  })

  ipcMain.handle("open-path", async (_event: IpcMainInvokeEvent, path: string, app?: string) => {
    if (!app) return shell.openPath(path)
    await new Promise<void>((resolve, reject) => {
      const [cmd, args] =
        process.platform === "darwin" ? (["open", ["-a", app, path]] as const) : ([app, [path]] as const)
      execFile(cmd, args, (err) => (err ? reject(err) : resolve()))
    })
  })

  ipcMain.handle("reveal-path", async (_event: IpcMainInvokeEvent, path: string) => {
    const exists = await stat(path).then(
      () => true,
      () => false,
    )
    if (!exists) return false
    shell.showItemInFolder(path)
    return true
  })

  ipcMain.handle("read-clipboard-image", () => {
    const image = clipboard.readImage()
    if (image.isEmpty()) return null
    const buffer = image.toPNG().buffer
    const size = image.getSize()
    return { buffer, width: size.width, height: size.height }
  })

  ipcMain.on("show-notification", (_event: IpcMainEvent, title: string, body?: string) => {
    new Notification({ title, body }).show()
  })

  ipcMain.handle("get-window-count", () => BrowserWindow.getAllWindows().length)

  ipcMain.handle("get-window-id", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) throw new Error("Window not found")
    const id = getWindowID(win)
    if (!id) throw new Error("Window ID not found")
    return id
  })

  ipcMain.handle("get-window-focused", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFocused() ?? false
  })

  ipcMain.handle("get-window-fullscreen", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFullScreen() ?? false
  })

  ipcMain.handle("set-window-focus", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.focus()
  })

  ipcMain.handle("show-window", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.show()
  })

  ipcMain.on("relaunch", () => {
    deps.relaunch()
  })

  ipcMain.handle("get-zoom-factor", (event: IpcMainInvokeEvent) => event.sender.getZoomFactor())
  ipcMain.handle("set-zoom-factor", (event: IpcMainInvokeEvent, factor: number) => {
    event.sender.setZoomFactor(factor)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    updateTitlebar(win)
  })
  ipcMain.handle("get-pinch-zoom-enabled", () => getPinchZoomEnabled())
  ipcMain.handle("set-pinch-zoom-enabled", (_event: IpcMainInvokeEvent, enabled: boolean) => {
    setPinchZoomEnabled(enabled)
  })
  ipcMain.handle("set-titlebar", (event: IpcMainInvokeEvent, theme: TitlebarTheme) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    setTitlebar(win, theme)
  })
  ipcMain.handle("run-desktop-menu-action", (event: IpcMainInvokeEvent, action: DesktopMenuAction) => {
    runDesktopMenuAction(BrowserWindow.fromWebContents(event.sender), action, {
      checkForUpdates: () => void deps.showUpdater(),
      relaunch: deps.relaunch,
    })
  })
}

export function sendMenuCommand(win: BrowserWindow, id: string) {
  win.webContents.send("menu-command", id)
}

export function sendDeepLinks(win: BrowserWindow, urls: string[]) {
  win.webContents.send("deep-link", urls)
}

function requireCodexID(value: string) {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) throw new Error("Invalid Codex identifier")
  return value
}

function requireCodexCwd(value?: string) {
  if (value === undefined) return
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error("Codex working directory must be absolute")
  return value
}

function requireCodexModelSelection(value: unknown): CodexModelSelection | undefined {
  if (value === undefined) return
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Codex model selection")
  const selection = value as Record<string, unknown>
  const read = (key: "model" | "modelProvider" | "effort") => {
    const item = selection[key]
    if (item === undefined) return
    if (typeof item !== "string" || item.length === 0 || item.length > 200) {
      throw new Error("Invalid Codex model selection")
    }
    return item
  }
  return {
    model: read("model"),
    modelProvider: read("modelProvider"),
    effort: read("effort"),
  }
}

function requireCodexTurnInput(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) throw new Error("Invalid Codex prompt")
  let textLength = 0
  let meaningful = false
  const result = value.map((item): Record<string, unknown> => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid Codex prompt item")
    const input = item as Record<string, unknown>
    if (input.type === "text") {
      if (typeof input.text !== "string") throw new Error("Invalid Codex prompt text")
      textLength += input.text.length
      if (textLength > 1_000_000) throw new Error("Codex prompt is too large")
      if (input.text.trim()) meaningful = true
      return { type: "text", text: input.text, text_elements: [] }
    }
    if (input.type === "localImage") {
      if (typeof input.path !== "string" || !isAbsolute(input.path) || input.path.length > 10_000) {
        throw new Error("Invalid Codex image path")
      }
      meaningful = true
      return { type: "localImage", path: input.path }
    }
    if (input.type === "image") {
      if (
        typeof input.url !== "string" ||
        input.url.length > 20_000_000 ||
        (!input.url.startsWith("data:image/") && !input.url.startsWith("https://") && !input.url.startsWith("http://"))
      ) {
        throw new Error("Invalid Codex image URL")
      }
      meaningful = true
      return { type: "image", url: input.url }
    }
    throw new Error("Unsupported Codex prompt item")
  })
  if (!meaningful) throw new Error("Codex prompt cannot be empty")
  return result
}

function requireCodexAnswers(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Codex answers")
  const entries = Object.entries(value)
  if (entries.length === 0 || entries.length > 20) throw new Error("Invalid Codex answers")
  return Object.fromEntries(
    entries.map(([questionID, answers]) => {
      if (
        !questionID ||
        questionID.length > 500 ||
        !Array.isArray(answers) ||
        answers.length === 0 ||
        answers.length > 20
      ) {
        throw new Error("Invalid Codex answer")
      }
      return [
        questionID,
        answers.map((answer) => {
          if (typeof answer !== "string" || answer.length > 100_000) throw new Error("Invalid Codex answer")
          return answer
        }),
      ]
    }),
  )
}
