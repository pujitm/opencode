import { Mark } from "@opencode-ai/ui/logo"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { IconButtonV2 } from "@opencode-ai/ui/v2/icon-button-v2"
import { useLocation } from "@solidjs/router"
import { createMemo, Show } from "solid-js"
import { useCodex } from "@/codex/context"
import { useCommand } from "@/context/command"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useServerSync } from "@/context/server-sync"
import { tabKey, useTabs } from "@/context/tabs"

const leaf = (path: string | undefined) => {
  const clean = path?.replace(/\/+$/, "")
  return clean?.split("/").at(-1) || "OpenCode"
}

export function FlatTitlebar() {
  const platform = usePlatform()
  const command = useCommand()
  const layout = useLayout()
  const location = useLocation()
  const tabs = useTabs()
  const codex = useCodex()
  const sync = useServerSync()

  const directory = createMemo(() => {
    if (location.pathname.startsWith("/codex/")) {
      const id = location.pathname.split("/")[2]
      return codex.threads().find((thread) => thread.id === id)?.cwd
    }

    const route = layout.route()
    if (route.type === "draft") {
      const tab = tabs.store.find((item) => item.type === "draft" && item.draftID === route.draftID)
      return tab?.type === "draft" ? tab.directory : undefined
    }
    if (route.type === "session") {
      const tab = tabs.store.find(
        (item) => item.type === "session" && item.server === route.server && item.sessionId === route.sessionId,
      )
      return tab ? tabs.info[tabKey(tab)]?.directory : undefined
    }
    return layout.home.selection().directory
  })

  const branch = createMemo(() => {
    if (location.pathname.startsWith("/codex/")) {
      const id = location.pathname.split("/")[2]
      return codex.threads().find((thread) => thread.id === id)?.gitInfo?.branch
    }
    const value = directory()
    if (!value) return
    return sync().child(value)[0].vcs?.branch
  })

  const mac = createMemo(() => platform.platform === "desktop" && platform.os === "macos")

  return (
    <header
      class="h-11 min-h-11 grid border-b border-v2-border-border-base bg-v2-background-bg-deep text-v2-text-text-base"
      style={{ "grid-template-columns": "var(--flat-sidebar-width) minmax(0, 1fr)" }}
      data-tauri-drag-region
    >
      <div
        class="min-w-0 flex items-center gap-2 px-4"
        classList={{ "pl-[84px]": mac() && !platform.windowFullscreen?.() }}
        data-tauri-drag-region
      >
        <span class="size-6 shrink-0 rounded-lg grid place-items-center bg-v2-icon-icon-accent text-v2-text-text-inverse">
          <Mark class="h-3.5 w-3" />
        </span>
        <span class="truncate text-14-medium">OpenCode</span>
      </div>

      <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-3" data-tauri-drag-region>
        <div />
        <div
          id="opencode-titlebar-center"
          class="min-w-0 flex items-center justify-center gap-1.5 text-12-regular text-v2-text-text-faint"
        >
          <span class="max-w-48 truncate">{leaf(directory())}</span>
          <Show when={branch()}>
            {(value) => (
              <>
                <span aria-hidden="true">·</span>
                <span class="max-w-36 truncate font-mono">{value()}</span>
              </>
            )}
          </Show>
        </div>
        <div class="min-w-0 flex items-center justify-end gap-1">
          <div id="opencode-titlebar-right" class="min-w-0 flex items-center justify-end gap-1" />
          <button
            type="button"
            class="hidden sm:flex h-7 items-center gap-2 rounded-lg border border-v2-border-border-base px-2.5 text-12-regular text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.98]"
            onClick={() => command.trigger("command.palette")}
            aria-label="Search and run commands"
          >
            <IconV2 name="magnifying-glass" />
            <span>Search</span>
            <kbd class="font-mono text-11-regular text-v2-text-text-faint">⌘K</kbd>
          </button>
          <IconButtonV2
            type="button"
            size="normal"
            variant="ghost-muted"
            icon={<IconV2 name="settings-gear" />}
            onClick={() => command.trigger("settings.open")}
            aria-label="Open settings"
          />
        </div>
      </div>
    </header>
  )
}
