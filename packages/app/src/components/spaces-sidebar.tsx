import { ContextMenu } from "@opencode-ai/ui/context-menu"
import { Icon } from "@opencode-ai/ui/icon"
import { useLocation, useNavigate } from "@solidjs/router"
import { createMemo, For, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { useCodex, type CodexThread } from "@/codex/context"
import { useCommand } from "@/context/command"
import { codexThreadRef, openCodeDraftRef, openCodeSessionRef, useSpaces, type Space } from "@/context/spaces"
import { tabHref, tabKey, useTabs, type Tab } from "@/context/tabs"

export function SpacesSidebar() {
  const spaces = useSpaces()
  const tabs = useTabs()
  const codex = useCodex()
  const command = useCommand()
  const navigate = useNavigate()
  const location = useLocation()
  const [state, setState] = createStore({
    editing: undefined as string | undefined,
    name: "",
  })

  const activeID = () => spaces.active().id
  const openCodeTabs = createMemo(() => tabs.store.filter((tab) => spaces.belongs(openCodeRef(tab), activeID())))
  const codexThreads = createMemo(() =>
    codex.threads().filter((thread) => spaces.belongs(codexThreadRef(thread.id), activeID())),
  )
  const selectedTab = (tab: Tab) => {
    if (tab.type === "draft") {
      return location.pathname === "/new-session" && location.query.draftId === tab.draftID
    }
    return location.pathname === tabHref(tab)
  }
  const selectedThread = (thread: CodexThread) => location.pathname === `/codex/${thread.id}`

  const beginRename = (space: Space) => {
    setState({ editing: space.id, name: space.name })
    queueMicrotask(() => document.querySelector<HTMLInputElement>("[data-space-name-input]")?.select())
  }

  const finishRename = () => {
    const id = state.editing
    if (!id) return
    spaces.rename(id, state.name)
    setState({ editing: undefined, name: "" })
  }

  const createSpace = () => {
    const space = spaces.create()
    openSpace(space)
    beginRename(space)
  }

  const openSpace = (space: Space) => {
    spaces.select(space.id)
    spaces.sidebar.open()
    if (location.pathname.startsWith("/codex")) {
      const thread = codex.threads().find((item) => spaces.belongs(codexThreadRef(item.id), space.id))
      navigate(thread ? `/codex/${thread.id}` : "/codex")
      return
    }
    const tab = tabs.store.find((item) => spaces.belongs(openCodeRef(item), space.id))
    if (tab) tabs.select(tab)
    else navigate("/")
  }

  const openOpenCode = () => {
    const tab = openCodeTabs()[0]
    if (tab) tabs.select(tab)
    else navigate("/")
  }

  const openCodex = () => {
    const thread = codexThreads()[0]
    navigate(thread ? `/codex/${thread.id}` : "/codex")
  }

  return (
    <aside
      class="h-full min-h-0 shrink-0 border-r border-v2-border-border-base bg-v2-background-bg-deep flex"
      aria-label="Spaces and tasks"
    >
      <div class="w-14 shrink-0 py-3 flex flex-col items-center gap-2">
        <button
          type="button"
          class="size-8 rounded-lg grid place-items-center text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.97] transition-transform duration-150"
          aria-label={spaces.sidebar.opened() ? "Collapse sidebar" : "Expand sidebar"}
          onClick={spaces.sidebar.toggle}
        >
          <Icon name="sidebar-active" size="small" />
        </button>

        <div class="w-6 h-px bg-v2-border-border-base my-1" />

        <For each={spaces.list()}>
          {(space) => (
            <ContextMenu>
              <ContextMenu.Trigger
                as="button"
                type="button"
                class="relative size-9 rounded-[11px] grid place-items-center text-white text-12-medium active:scale-[0.97] transition-transform duration-150"
                classList={{
                  "ring-2 ring-v2-border-border-focus ring-offset-2 ring-offset-v2-background-bg-deep":
                    activeID() === space.id,
                }}
                style={{ "background-color": space.color }}
                aria-label={space.name}
                aria-pressed={activeID() === space.id}
                onClick={() => openSpace(space)}
              >
                {spaceInitials(space.name)}
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content>
                  <ContextMenu.Item
                    onSelect={() => {
                      openSpace(space)
                      beginRename(space)
                    }}
                  >
                    <ContextMenu.ItemLabel>Rename space</ContextMenu.ItemLabel>
                  </ContextMenu.Item>
                  <Show when={space.id !== "inbox"}>
                    <ContextMenu.Separator />
                    <ContextMenu.Item onSelect={() => spaces.remove(space.id)}>
                      <ContextMenu.ItemLabel>Delete space</ContextMenu.ItemLabel>
                    </ContextMenu.Item>
                  </Show>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu>
          )}
        </For>

        <button
          type="button"
          class="size-9 rounded-[11px] grid place-items-center text-v2-icon-icon-muted border border-dashed border-v2-border-border-base hover:text-v2-icon-icon-base hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.97] transition-transform duration-150"
          aria-label="Create space"
          onClick={createSpace}
        >
          <Icon name="plus-small" size="small" />
        </button>

        <div class="flex-1" />

        <div
          class="size-2 rounded-full mb-1"
          classList={{
            "bg-v2-state-fg-success": codex.status().state === "ready",
            "bg-v2-state-fg-warning": codex.status().state === "starting",
            "bg-v2-icon-icon-muted": codex.status().state !== "ready" && codex.status().state !== "starting",
          }}
          title={`Codex runtime: ${codex.status().state}`}
        />
      </div>

      <Show when={spaces.sidebar.opened()}>
        <div class="w-[260px] min-w-0 pb-3 flex flex-col">
          <div class="h-14 px-3 flex items-center gap-2">
            <Show
              when={state.editing === activeID()}
              fallback={
                <button
                  type="button"
                  class="min-w-0 flex-1 text-left text-15-medium text-v2-text-text-base truncate"
                  onDblClick={() => beginRename(spaces.active())}
                >
                  {spaces.active().name}
                </button>
              }
            >
              <input
                data-space-name-input
                class="min-w-0 flex-1 rounded-md bg-v2-background-bg-layer-01 px-2 py-1 text-14-medium text-v2-text-text-base outline-none ring-1 ring-v2-border-border-focus"
                value={state.name}
                onInput={(event) => setState("name", event.currentTarget.value)}
                onBlur={finishRename}
                onKeyDown={(event) => {
                  if (event.key === "Enter") finishRename()
                  if (event.key !== "Escape") return
                  setState({ editing: undefined, name: "" })
                }}
              />
            </Show>
            <button
              type="button"
              class="size-7 rounded-md grid place-items-center text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.97]"
              aria-label="New space"
              onClick={createSpace}
            >
              <Icon name="plus-small" size="small" />
            </button>
            <Show when={activeID() !== "inbox"}>
              <button
                type="button"
                class="size-7 rounded-md grid place-items-center text-v2-icon-icon-muted hover:text-v2-state-fg-danger hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.97]"
                aria-label="Delete space"
                onClick={() => spaces.remove(activeID())}
              >
                <Icon name="trash" size="small" />
              </button>
            </Show>
          </div>

          <div class="px-2 pb-2 grid grid-cols-2 gap-1">
            <button
              type="button"
              class="h-8 px-2 rounded-lg flex items-center gap-2 text-12-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.98]"
              classList={{
                "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": !location.pathname.startsWith("/codex"),
              }}
              onClick={openOpenCode}
            >
              <Icon name="code" size="small" />
              OpenCode
            </button>
            <button
              type="button"
              class="h-8 px-2 rounded-lg flex items-center gap-2 text-12-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.98]"
              classList={{
                "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": location.pathname.startsWith("/codex"),
              }}
              onClick={openCodex}
            >
              <Icon name="terminal" size="small" />
              Codex
            </button>
          </div>

          <div class="flex-1 min-h-0 overflow-y-auto px-2">
            <SidebarSection label="OpenCode" count={openCodeTabs().length}>
              <For each={openCodeTabs()}>
                {(tab) => (
                  <AssignableRow
                    active={selectedTab(tab)}
                    title={tabTitle(tab, tabs.info[tabKey(tab)])}
                    detail={
                      tab.type === "draft" ? shortPath(tab.directory) : shortPath(tabs.info[tabKey(tab)]?.directory)
                    }
                    refID={openCodeRef(tab)}
                    onSelect={() => tabs.select(tab)}
                  />
                )}
              </For>
            </SidebarSection>

            <SidebarSection label="Codex" count={codexThreads().length}>
              <For each={codexThreads()}>
                {(thread) => (
                  <AssignableRow
                    active={selectedThread(thread)}
                    title={thread.name || thread.preview || "Untitled Codex task"}
                    detail={shortPath(thread.cwd)}
                    refID={codexThreadRef(thread.id)}
                    working={threadWorking(thread)}
                    onSelect={() => navigate(`/codex/${thread.id}`)}
                  />
                )}
              </For>
            </SidebarSection>

            <Show when={openCodeTabs().length === 0 && codexThreads().length === 0}>
              <div class="mx-2 mt-8 rounded-xl border border-dashed border-v2-border-border-base px-4 py-5 text-center">
                <div class="text-13-medium text-v2-text-text-base">This space is clear</div>
                <p class="mt-1 text-12-regular leading-5 text-v2-text-text-muted">
                  Right-click any task in another space to move it here.
                </p>
              </div>
            </Show>
          </div>

          <button
            type="button"
            class="mx-3 mt-2 h-9 rounded-lg bg-v2-background-bg-layer-01 text-13-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.98]"
            onClick={() => (location.pathname.startsWith("/codex") ? navigate("/codex") : command.trigger("tab.new"))}
          >
            New task
          </button>
        </div>
      </Show>
    </aside>
  )
}

function SidebarSection(props: { label: string; count: number; children: JSX.Element }) {
  return (
    <section class="mb-4">
      <div class="h-7 px-2 flex items-center justify-between text-11-medium uppercase tracking-[0.08em] text-v2-text-text-muted">
        <span>{props.label}</span>
        <span>{props.count}</span>
      </div>
      <div class="space-y-0.5">{props.children}</div>
    </section>
  )
}

function AssignableRow(props: {
  title: string
  detail?: string
  refID: string
  active: boolean
  working?: boolean
  onSelect: () => void
}) {
  const spaces = useSpaces()
  return (
    <ContextMenu>
      <ContextMenu.Trigger
        as="button"
        type="button"
        class="group w-full min-w-0 rounded-lg px-2 py-1.5 flex items-center gap-2 text-left hover:bg-v2-overlay-simple-overlay-hover active:scale-[0.99]"
        classList={{ "bg-v2-overlay-simple-overlay-pressed": props.active }}
        onClick={props.onSelect}
      >
        <span
          class="size-1.5 shrink-0 rounded-full"
          classList={{
            "bg-v2-state-fg-success": props.working,
            "bg-v2-icon-icon-muted": !props.working,
          }}
        />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-13-medium text-v2-text-text-base">{props.title}</span>
          <Show when={props.detail}>
            <span class="block truncate text-11-regular text-v2-text-text-muted">{props.detail}</span>
          </Show>
        </span>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content>
          <For each={spaces.list()}>
            {(space) => (
              <ContextMenu.Item
                disabled={spaces.assignment(props.refID) === space.id}
                onSelect={() => {
                  spaces.assign(props.refID, space.id)
                  if (props.active) spaces.select(space.id)
                }}
              >
                <ContextMenu.ItemLabel>Move to {space.name}</ContextMenu.ItemLabel>
              </ContextMenu.Item>
            )}
          </For>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}

function openCodeRef(tab: Tab) {
  if (tab.type === "draft") return openCodeDraftRef(tab.server, tab.draftID)
  return openCodeSessionRef(tab.server, tab.sessionId)
}

function tabTitle(tab: Tab, info?: { title?: string }) {
  if (info?.title) return info.title
  if (tab.type === "draft") return "New OpenCode task"
  return "OpenCode task"
}

function shortPath(path?: string) {
  if (!path) return
  const parts = path.replaceAll("\\", "/").split("/").filter(Boolean)
  return parts.at(-1) || path
}

function spaceInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join("")
}

function threadWorking(thread: CodexThread) {
  if (!thread.status || typeof thread.status !== "object" || Array.isArray(thread.status)) return false
  const status = thread.status as Record<string, unknown>
  return status.type === "active" || status.type === "running"
}
