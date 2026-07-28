import { Avatar } from "@opencode-ai/ui/v2/avatar-v2"
import { Icon as LegacyIcon } from "@opencode-ai/ui/icon"
import { Icon as IconV2 } from "@opencode-ai/ui/v2/icon"
import { IconButtonV2 } from "@opencode-ai/ui/v2/icon-button-v2"
import { MenuV2 } from "@opencode-ai/ui/v2/menu-v2"
import { useLocation, useNavigate } from "@solidjs/router"
import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { useCodex, type CodexThread } from "@/codex/context"
import { useLayout, type LocalProject } from "@/context/layout"
import { useServer } from "@/context/server"
import { codexThreadRef, openCodeDraftRef, openCodeSessionRef, useSpaces, type Space } from "@/context/spaces"
import { tabHref, tabKey, useTabs, type Tab } from "@/context/tabs"
import { SessionTabAvatar } from "@/pages/layout/session-tab-avatar"

type Scope = "recent" | "pinned" | "all"

type FlatTask = {
  id: string
  title: string
  directory: string
  groupKey: string
  groupName: string
  detail: string
  active: boolean
  working: boolean
  recency: number
  runtime: "OpenCode" | "Codex"
  tab?: Tab
  thread?: CodexThread
  onSelect: () => void
}

type TaskGroup = {
  key: string
  name: string
  directory: string
  project?: LocalProject
  tasks: FlatTask[]
}

const leaf = (path: string | undefined) => {
  const clean = path?.replace(/\/+$/, "")
  return clean?.split("/").at(-1) || "Unsorted"
}

const repositoryName = (url: string | undefined) => {
  const name = url
    ?.replace(/\.git$/, "")
    .split("/")
    .at(-1)
  return name || undefined
}

const workspaceName = (path: string) => {
  const parts = path.replace(/\/+$/, "").split("/")
  const worktrees = parts.lastIndexOf("worktrees")
  if (worktrees > 0) return parts[worktrees - 1] || leaf(path)
  return leaf(path)
}

const taskRef = (tab: Tab) =>
  tab.type === "draft" ? openCodeDraftRef(tab.server, tab.draftID) : openCodeSessionRef(tab.server, tab.sessionId)

const spaceInitials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join("") || "S"

export function FlatSidebar() {
  const spaces = useSpaces()
  const tabs = useTabs()
  const codex = useCodex()
  const layout = useLayout()
  const server = useServer()
  const navigate = useNavigate()
  const location = useLocation()
  const [scope, setScope] = createSignal<Scope>("recent")
  const [expanded, setExpanded] = createStore<Record<string, boolean>>({})
  const [sidebarState, setSidebarState] = createStore({ renaming: false, name: "" })

  const projectFor = (directory: string) =>
    layout.projects
      .list()
      .find((project) => directory === project.worktree || directory.startsWith(`${project.worktree}/`))

  const openCodeTasks = createMemo<FlatTask[]>(() =>
    tabs.store.map((tab, index) => {
      const info = tabs.info[tabKey(tab)]
      const directory = tab.type === "draft" ? tab.directory : info?.directory || ""
      const active =
        tab.type === "draft"
          ? location.pathname === "/new-session" && location.query.draftId === tab.draftID
          : location.pathname === tabHref(tab)
      return {
        id: taskRef(tab),
        title: tab.type === "draft" ? "New task" : info?.title || "Untitled task",
        directory,
        groupKey: projectFor(directory)?.worktree || directory || "OpenCode",
        groupName: leaf(projectFor(directory)?.worktree || directory || "OpenCode"),
        detail: `${leaf(directory)} · OpenCode`,
        active,
        working: false,
        recency: active ? Number.MAX_SAFE_INTEGER : tabs.store.length - index,
        runtime: "OpenCode" as const,
        tab,
        onSelect: () => tabs.select(tab),
      }
    }),
  )

  const codexTasks = createMemo<FlatTask[]>(() =>
    codex
      .threads()
      .slice()
      .sort((a, b) => (b.recencyAt ?? b.updatedAt) - (a.recencyAt ?? a.updatedAt))
      .map((thread) => {
        const repository = repositoryName(thread.gitInfo?.repositoryUrl) || workspaceName(thread.cwd)
        return {
          id: codexThreadRef(thread.id),
          title: thread.name || thread.preview || "Untitled task",
          directory: thread.cwd,
          groupKey: `codex:${repository}`,
          groupName: repository,
          detail: `${leaf(thread.cwd)} · Codex`,
          active: location.pathname === `/codex/${thread.id}`,
          working: Boolean(codex.activeTurn(thread.id)),
          recency: thread.recencyAt ?? thread.updatedAt,
          runtime: "Codex" as const,
          thread,
          onSelect: () => navigate(`/codex/${thread.id}`),
        }
      }),
  )

  const allTasks = createMemo(() => [...openCodeTasks(), ...codexTasks()])
  const spaceTasks = createMemo(() => allTasks().filter((task) => spaces.belongs(task.id)))
  const recentTasks = createMemo(() =>
    spaceTasks()
      .slice()
      .sort((a, b) => Number(b.active) - Number(a.active) || b.recency - a.recency)
      .slice(0, 12),
  )
  const visibleTasks = createMemo(() => {
    if (scope() === "pinned") return []
    if (scope() === "all") return spaceTasks()
    return recentTasks()
  })
  const groups = createMemo<TaskGroup[]>(() => {
    const result = new Map<string, TaskGroup>()
    for (const task of visibleTasks()) {
      const project = projectFor(task.directory)
      const directory = project?.worktree || task.directory || task.runtime
      const key = task.groupKey
      const group = result.get(key) ?? {
        key,
        name: task.groupName,
        directory,
        project,
        tasks: [],
      }
      group.tasks.push(task)
      result.set(key, group)
    }
    const active = (group: TaskGroup) => group.tasks.some((task) => task.active)
    return [...result.values()]
      .map((group) => ({
        ...group,
        tasks: group.tasks.slice().sort((a, b) => Number(b.active) - Number(a.active)),
      }))
      .sort((a, b) => Number(active(b)) - Number(active(a)))
  })

  const openSpace = (space: Space) => {
    spaces.select(space.id)
    setScope("recent")
    const task = allTasks()
      .filter((item) => spaces.belongs(item.id, space.id))
      .sort((a, b) => Number(b.active) - Number(a.active) || b.recency - a.recency)[0]
    if (task) task.onSelect()
    else navigate("/")
  }

  const createSpace = () => {
    const space = spaces.create("New space")
    openSpace(space)
  }

  const beginRename = () => {
    setSidebarState({ renaming: true, name: spaces.active().name })
  }

  const finishRename = () => {
    if (sidebarState.name.trim()) spaces.rename(spaces.active().id, sidebarState.name)
    setSidebarState({ renaming: false, name: "" })
  }

  const createTask = async () => {
    const directory =
      visibleTasks().find((task) => task.directory)?.directory ||
      layout.home.selection().directory ||
      layout.projects.list()[0]?.worktree
    if (location.pathname.startsWith("/codex")) {
      navigate("/codex")
      return
    }
    if (!directory) {
      navigate("/")
      return
    }
    const tab = await tabs.newDraft({ server: server.key, directory })
    spaces.assign(taskRef(tab), spaces.active().id)
  }

  return (
    <aside
      class="hidden md:flex h-full min-h-0 w-(--flat-sidebar-width) shrink-0 flex-col bg-v2-background-bg-deep text-v2-text-text-base"
      aria-label="Spaces and tasks"
    >
      <div class="relative h-14 shrink-0 border-b border-v2-border-border-muted px-2">
        <div class="flex h-full items-center">
          <MenuV2 placement="bottom-start" gutter={2}>
            <MenuV2.Trigger
              class="group h-10 min-w-0 flex-1 rounded-lg px-[9px] text-left hover:bg-v2-overlay-simple-overlay-hover focus-visible:outline-none"
              aria-label="Switch space"
            >
              <div class="flex min-w-0 items-center gap-[9px]">
                <Avatar
                  fallback={spaceInitials(spaces.active().name)}
                  kind="org"
                  background={spaces.active().color}
                  foreground="#ffffff"
                  class="shrink-0"
                  style={{ width: "24px", height: "24px", "border-radius": "7px" }}
                />
                <div class="min-w-0 flex-1 flex flex-col gap-px">
                  <div class="truncate text-[14px] font-medium leading-[17px]">{spaces.active().name}</div>
                  <div class="font-mono text-[9px] leading-[11px] text-v2-text-text-faint">
                    {spaceTasks().length} active tasks
                  </div>
                </div>
                <span class="grid size-[18px] shrink-0 place-items-center">
                  <IconV2 name="chevron-down" size="small" class="text-v2-icon-icon-muted" />
                </span>
              </div>
            </MenuV2.Trigger>
            <MenuV2.Portal>
              <MenuV2.Content
                class="max-h-[min(420px,calc(100vh-140px))] overflow-y-auto"
                style={{
                  width: "calc(var(--kb-popper-anchor-width) + 20px)",
                  padding: "6px",
                  "border-radius": "8px",
                  background: "#242424",
                  border: "1px solid #3a3a3a",
                  "box-shadow": "0 12px 24px #00000061, 0 2px 6px #0000003d",
                }}
              >
                <MenuV2.Group>
                  <MenuV2.GroupLabel class="!h-6 !px-2 !text-[10px] !leading-3 !tracking-[0.06em]">
                    Spaces
                  </MenuV2.GroupLabel>
                  <MenuV2.RadioGroup
                    value={spaces.active().id}
                    onChange={(id) => {
                      const space = spaces.list().find((item) => item.id === id)
                      if (space) openSpace(space)
                    }}
                  >
                    <For each={spaces.list()}>
                      {(space, index) => (
                        <MenuV2.RadioItem
                          value={space.id}
                          closeOnSelect
                          shortcut={spaces.active().id !== space.id && index() < 9 ? `⌘${index() + 1}` : undefined}
                          class="!h-[38px] !rounded-md !px-2 [--menu-v2-accent:#fab283] [&[data-checked]]:!bg-[#2e2e2e]"
                          style={{ "--menu-v2-accent": "#fab283" }}
                        >
                          <span class="flex min-w-0 flex-1 items-center gap-2">
                            <span class="grid w-7 shrink-0 place-items-start">
                              <Avatar
                                fallback={spaceInitials(space.name)}
                                kind="org"
                                size="normal"
                                background={space.color}
                                foreground="#ffffff"
                                style={{ "border-radius": "6px" }}
                              />
                            </span>
                            <span class="min-w-0 flex-1">
                              <span class="block truncate text-[12px] font-medium leading-4">{space.name}</span>
                              <span class="block font-mono text-[9px] leading-3 text-v2-text-text-faint">
                                {allTasks().filter((task) => spaces.belongs(task.id, space.id)).length} active tasks
                              </span>
                            </span>
                          </span>
                        </MenuV2.RadioItem>
                      )}
                    </For>
                  </MenuV2.RadioGroup>
                </MenuV2.Group>
                <MenuV2.Separator class="!mx-0 !my-0 !w-full !bg-[#3a3a3a]" />
                <MenuV2.Item class="!h-[34px] !rounded-md !px-2" onSelect={createSpace}>
                  <span class="flex items-center">
                    <span class="grid w-7 shrink-0 place-items-start">
                      <IconV2 name="plus" />
                    </span>
                    <span class="text-[12px] leading-4">Create new space</span>
                  </span>
                </MenuV2.Item>
              </MenuV2.Content>
            </MenuV2.Portal>
          </MenuV2>

          <MenuV2 placement="bottom-end" gutter={6}>
            <MenuV2.Trigger
              class="size-7 shrink-0 rounded-md grid place-items-center text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover focus-visible:outline-none data-[expanded]:bg-v2-overlay-simple-overlay-pressed"
              aria-label="Space actions"
            >
              <IconV2 name="outline-dots" size="small" />
            </MenuV2.Trigger>
            <MenuV2.Portal>
              <MenuV2.Content>
                <MenuV2.Item onSelect={beginRename}>Rename space</MenuV2.Item>
                <Show when={spaces.active().id !== "inbox"}>
                  <MenuV2.Separator />
                  <MenuV2.Item onSelect={() => spaces.remove(spaces.active().id)}>Delete space</MenuV2.Item>
                </Show>
              </MenuV2.Content>
            </MenuV2.Portal>
          </MenuV2>
        </div>
        <Show when={sidebarState.renaming}>
          <div class="absolute inset-0 z-10 flex items-center gap-[9px] bg-v2-background-bg-deep px-[17px]">
            <Avatar
              fallback={spaceInitials(spaces.active().name)}
              kind="org"
              background={spaces.active().color}
              foreground="#ffffff"
              class="shrink-0"
              style={{ width: "24px", height: "24px", "border-radius": "7px" }}
            />
            <input
              ref={(element) => queueMicrotask(() => element.select())}
              class="h-8 min-w-0 flex-1 rounded-md border border-v2-border-border-focus bg-v2-background-bg-layer-01 px-2 text-13-medium text-v2-text-text-base outline-none"
              value={sidebarState.name}
              aria-label="Space name"
              onInput={(event) => setSidebarState("name", event.currentTarget.value)}
              onBlur={finishRename}
              onKeyDown={(event) => {
                if (event.key === "Enter") finishRename()
                if (event.key !== "Escape") return
                setSidebarState({ renaming: false, name: "" })
              }}
            />
            <IconButtonV2
              type="button"
              size="normal"
              variant="ghost-muted"
              icon={<IconV2 name="check" />}
              onMouseDown={(event) => event.preventDefault()}
              onClick={finishRename}
              aria-label="Save space name"
            />
          </div>
        </Show>
      </div>

      <div class="flex-1 min-h-0 overflow-y-auto px-2 py-3">
        <SidebarSection label="Quick access">
          <QuickAccessRow
            icon="reset"
            label="Recents"
            count={recentTasks().length}
            active={scope() === "recent"}
            onSelect={() => setScope("recent")}
          />
          <QuickAccessRow
            icon="review"
            label="Pinned"
            count={0}
            active={scope() === "pinned"}
            onSelect={() => setScope("pinned")}
          />
          <QuickAccessRow
            icon="menu"
            label="All tasks"
            count={spaceTasks().length}
            active={scope() === "all"}
            onSelect={() => setScope("all")}
          />
        </SidebarSection>

        <SidebarSection label="Folders" action={<IconV2 name="plus" />}>
          <Show
            when={groups().length > 0}
            fallback={
              <div class="mx-2 mt-2 rounded-lg border border-dashed border-v2-border-border-base px-3 py-4 text-center">
                <div class="text-13-medium">No tasks here</div>
                <p class="mt-1 text-12-regular leading-5 text-v2-text-text-faint">Start a task or switch spaces.</p>
              </div>
            }
          >
            <For each={groups()}>
              {(group) => (
                <FolderGroup
                  group={group}
                  expanded={expanded[group.key] !== false}
                  onToggle={() => setExpanded(group.key, (value) => value === false)}
                  spaces={spaces.list()}
                  activeSpace={spaces.active().id}
                  onMove={(task, space) => spaces.assign(task.id, space.id)}
                />
              )}
            </For>
          </Show>
        </SidebarSection>
      </div>

      <div class="h-11 shrink-0 border-t border-v2-border-border-muted px-2.5 flex items-center">
        <IconButtonV2
          type="button"
          variant="ghost-muted"
          size="large"
          icon={<LegacyIcon name="trash" size="small" />}
          disabled={spaces.active().id === "inbox"}
          onClick={() => spaces.remove(spaces.active().id)}
          aria-label="Delete current space"
        />
        <div class="min-w-0 flex-1 flex items-center justify-center gap-[7px]" aria-label="Spaces">
          <For each={spaces.list()}>
            {(space) => (
              <button
                type="button"
                class="shrink-0 rounded-full bg-[#505050]"
                classList={{
                  "size-[7px] bg-v2-text-text-base shadow-[0_0_0_2px_#ededed14]": spaces.active().id === space.id,
                  "size-[5px]": spaces.active().id !== space.id,
                }}
                onClick={() => openSpace(space)}
                aria-label={`Switch to ${space.name}`}
                aria-current={spaces.active().id === space.id ? "page" : undefined}
              />
            )}
          </For>
        </div>
        <IconButtonV2
          type="button"
          variant="ghost-muted"
          size="large"
          icon={<IconV2 name="plus" />}
          onClick={() => void createTask()}
          aria-label="Create task"
        />
      </div>
    </aside>
  )
}

function SidebarSection(props: { label: string; action?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="mb-4">
      <div class="h-5 px-2 flex items-center justify-between text-11-medium uppercase tracking-[0.06em] text-v2-text-text-faint">
        <span>{props.label}</span>
        <Show when={props.action}>
          <span class="text-v2-icon-icon-muted">{props.action}</span>
        </Show>
      </div>
      <div class="space-y-0.5">{props.children}</div>
    </section>
  )
}

function QuickAccessRow(props: {
  icon: "reset" | "review" | "menu"
  label: string
  count: number
  active: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      class="h-8 w-full rounded-md px-2 flex items-center text-left text-13-regular text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover"
      classList={{ "text-v2-text-text-base": props.active }}
      onClick={props.onSelect}
    >
      <span class="grid w-5 shrink-0 place-items-start">
        <IconV2 name={props.icon} size="small" class="text-v2-icon-icon-muted" />
      </span>
      <span class="min-w-0 flex-1 truncate">{props.label}</span>
      <span class="w-[22px] shrink-0 text-right font-mono text-11-regular text-v2-text-text-faint">{props.count}</span>
    </button>
  )
}

function FolderGroup(props: {
  group: TaskGroup
  expanded: boolean
  spaces: Space[]
  activeSpace: string
  onToggle: () => void
  onMove: (task: FlatTask, space: Space) => void
}) {
  return (
    <div>
      <button
        type="button"
        class="h-9 w-full rounded-lg px-2 flex items-center gap-2 text-left text-13-regular text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover"
        onClick={props.onToggle}
        aria-expanded={props.expanded}
      >
        <IconV2
          name="chevron-down"
          class="shrink-0 transition-transform duration-150"
          classList={{ "-rotate-90": !props.expanded }}
        />
        <IconV2 name="folder" class="shrink-0 text-v2-icon-icon-accent" />
        <span class="min-w-0 flex-1 truncate text-v2-text-text-base">{props.group.name}</span>
        <span class="font-mono text-11-regular text-v2-text-text-faint">{props.group.tasks.length}</span>
      </button>
      <Show when={props.expanded}>
        <div class="ml-4 border-l border-v2-border-border-base pl-1.5">
          <For each={props.group.tasks}>
            {(task) => (
              <TaskRow
                task={task}
                project={props.group.project}
                spaces={props.spaces}
                activeSpace={props.activeSpace}
                onMove={(space) => props.onMove(task, space)}
              />
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

function TaskRow(props: {
  task: FlatTask
  project?: LocalProject
  spaces: Space[]
  activeSpace: string
  onMove: (space: Space) => void
}) {
  return (
    <div
      class="group/task relative min-h-12 rounded-lg flex items-center hover:bg-v2-overlay-simple-overlay-hover"
      classList={{ "bg-v2-overlay-simple-overlay-pressed": props.task.active }}
    >
      <Show when={props.task.active}>
        <span class="absolute inset-y-2 left-0 w-0.5 rounded-full bg-v2-icon-icon-accent" />
      </Show>
      <button
        type="button"
        class="min-w-0 flex-1 self-stretch px-2 pl-3 flex items-center gap-2 text-left active:scale-[0.995]"
        onClick={props.task.onSelect}
      >
        <TaskAvatar task={props.task} project={props.project} />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-13-medium text-v2-text-text-base">{props.task.title}</span>
          <span class="block truncate font-mono text-11-regular text-v2-text-text-faint">{props.task.detail}</span>
        </span>
        <span
          class="size-1.5 shrink-0 rounded-full"
          classList={{
            "bg-v2-state-fg-success": props.task.working,
            "bg-v2-icon-icon-accent": props.task.active && !props.task.working,
            "bg-v2-icon-icon-muted": !props.task.active && !props.task.working,
          }}
        />
      </button>
      <MenuV2 placement="bottom-end" gutter={4}>
        <MenuV2.Trigger
          class="mr-1 size-7 shrink-0 rounded-md grid place-items-center text-v2-icon-icon-muted opacity-0 hover:bg-v2-overlay-simple-overlay-hover group-hover/task:opacity-100 focus-visible:opacity-100 data-[expanded]:opacity-100"
          aria-label={`Actions for ${props.task.title}`}
        >
          <IconV2 name="outline-dots" />
        </MenuV2.Trigger>
        <MenuV2.Portal>
          <MenuV2.Content>
            <MenuV2.Group>
              <MenuV2.GroupLabel>Move to space</MenuV2.GroupLabel>
              <For each={props.spaces}>
                {(space) => (
                  <MenuV2.Item onSelect={() => props.onMove(space)}>
                    <span class="flex min-w-0 items-center gap-2">
                      <span class="size-2 rounded-sm" style={{ "background-color": space.color }} />
                      <span class="min-w-0 flex-1 truncate">{space.name}</span>
                      <Show when={space.id === props.activeSpace}>
                        <IconV2 name="check" />
                      </Show>
                    </span>
                  </MenuV2.Item>
                )}
              </For>
            </MenuV2.Group>
          </MenuV2.Content>
        </MenuV2.Portal>
      </MenuV2>
    </div>
  )
}

function TaskAvatar(props: { task: FlatTask; project?: LocalProject }) {
  return (
    <Show
      when={props.task.tab?.type === "session" && props.task.directory}
      fallback={
        <Avatar
          fallback={props.task.runtime === "Codex" ? "C" : leaf(props.task.directory)}
          kind="org"
          size="small"
          background={props.task.runtime === "Codex" ? "var(--v2-icon-icon-accent)" : undefined}
          foreground={props.task.runtime === "Codex" ? "var(--v2-text-text-inverse)" : undefined}
          class="shrink-0"
        />
      }
    >
      <SessionTabAvatar
        project={props.project}
        directory={props.task.directory}
        sessionId={props.task.tab!.type === "session" ? props.task.tab!.sessionId : ""}
        server={props.task.tab!.server}
        revealProjectOnHover={false}
      />
    </Show>
  )
}
