import { createSimpleContext } from "@opencode-ai/ui/context"
import { createEffect, createMemo } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { Persist, persisted } from "@/utils/persist"
import { uuid } from "@/utils/uuid"

export type Space = {
  id: string
  name: string
  color: string
}

type SpacesGlobal = {
  items: Space[]
  assignments: Record<string, string>
}

type SpacesView = {
  active: string
  sidebarOpened: boolean
}

export const DEFAULT_SPACE_ID = "inbox"
export const DEFAULT_SPACE: Space = {
  id: DEFAULT_SPACE_ID,
  name: "Work",
  color: "#fab283",
}

const colors = ["#fab283", "#3250df", "#2eaf5a", "#623be2", "#c65a82", "#8b6b4f"]

export function openCodeSessionRef(server: string, sessionID: string) {
  return `opencode:${server}:${sessionID}`
}

export function openCodeDraftRef(server: string, draftID: string) {
  return `opencode-draft:${server}:${draftID}`
}

export function codexThreadRef(threadID: string) {
  return `codex:${threadID}`
}

export const { use: useSpaces, provider: SpacesProvider } = createSimpleContext({
  name: "Spaces",
  gate: true,
  init: () => {
    const [global, setGlobal, , globalReady] = persisted(
      {
        ...Persist.global("spaces.v1"),
        migrate: repairSpaces,
      },
      createStore<SpacesGlobal>({
        items: [DEFAULT_SPACE],
        assignments: {},
      }),
    )
    const [view, setView, , viewReady] = persisted(
      {
        ...Persist.window("spaces.view.v1"),
        migrate: repairSpacesView,
      },
      createStore<SpacesView>({
        active: DEFAULT_SPACE_ID,
        sidebarOpened: true,
      }),
    )

    const active = createMemo(
      () => global.items.find((space) => space.id === view.active) ?? global.items[0] ?? DEFAULT_SPACE,
    )
    const ready = createMemo(() => globalReady() && viewReady())

    createEffect(() => {
      if (!ready()) return
      if (global.items.some((space) => space.id === view.active)) return
      setView("active", global.items[0]?.id ?? DEFAULT_SPACE_ID)
    })

    return {
      ready,
      list: createMemo(() => global.items),
      active,
      assignments: createMemo(() => global.assignments),
      select(id: string) {
        if (!global.items.some((space) => space.id === id)) return
        setView("active", id)
      },
      create(name?: string) {
        const id = uuid()
        const space = {
          id,
          name: name?.trim() || `Space ${global.items.length + 1}`,
          color: colors[global.items.length % colors.length] ?? DEFAULT_SPACE.color,
        }
        setGlobal("items", (items) => [...items, space])
        setView("active", id)
        return space
      },
      rename(id: string, name: string) {
        const next = name.trim()
        if (!next) return
        setGlobal("items", (space) => space.id === id, "name", next)
      },
      recolor(id: string, color: string) {
        if (!/^#[0-9a-f]{6}$/i.test(color)) return
        setGlobal("items", (space) => space.id === id, "color", color)
      },
      remove(id: string) {
        if (id === DEFAULT_SPACE_ID) return
        setGlobal(
          produce((draft) => {
            draft.items = draft.items.filter((space) => space.id !== id)
            Object.entries(draft.assignments).forEach(([ref, spaceID]) => {
              if (spaceID === id) draft.assignments[ref] = DEFAULT_SPACE_ID
            })
          }),
        )
        if (view.active === id) setView("active", DEFAULT_SPACE_ID)
      },
      reorder(ids: string[]) {
        const byID = new Map(global.items.map((space) => [space.id, space]))
        const next = ids.map((id) => byID.get(id)).filter((space): space is Space => !!space)
        if (next.length !== global.items.length) return
        setGlobal("items", reconcile(next))
      },
      assign(ref: string, spaceID: string) {
        if (!global.items.some((space) => space.id === spaceID)) return
        setGlobal("assignments", ref, spaceID)
      },
      transfer(from: string, to: string) {
        const spaceID = global.assignments[from] ?? DEFAULT_SPACE_ID
        setGlobal(
          "assignments",
          produce((assignments) => {
            assignments[to] = spaceID
            delete assignments[from]
          }),
        )
      },
      unassign(ref: string) {
        setGlobal(
          "assignments",
          produce((assignments) => {
            delete assignments[ref]
          }),
        )
      },
      assignment(ref: string) {
        const id = global.assignments[ref]
        if (id && global.items.some((space) => space.id === id)) return id
        return DEFAULT_SPACE_ID
      },
      belongs(ref: string, spaceID = active().id) {
        const id = global.assignments[ref]
        return (id ?? DEFAULT_SPACE_ID) === spaceID
      },
      sidebar: {
        opened: createMemo(() => view.sidebarOpened),
        toggle() {
          setView("sidebarOpened", (opened) => !opened)
        },
        open() {
          setView("sidebarOpened", true)
        },
        close() {
          setView("sidebarOpened", false)
        },
      },
    }
  },
})

export function repairSpaces(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { items: [DEFAULT_SPACE], assignments: {} }
  }
  const input = value as Partial<SpacesGlobal>
  const items = Array.isArray(input.items)
    ? input.items.filter(
        (space): space is Space =>
          !!space &&
          typeof space === "object" &&
          typeof space.id === "string" &&
          typeof space.name === "string" &&
          typeof space.color === "string",
      )
    : []
  const withDefault = (items.some((space) => space.id === DEFAULT_SPACE_ID) ? items : [DEFAULT_SPACE, ...items]).map(
    (space) =>
      space.id === DEFAULT_SPACE_ID && space.color.toLowerCase() === "#7c6df2"
        ? { ...space, color: DEFAULT_SPACE.color }
        : space,
  )
  const ids = new Set(withDefault.map((space) => space.id))
  const assignments =
    input.assignments && typeof input.assignments === "object" && !Array.isArray(input.assignments)
      ? Object.fromEntries(
          Object.entries(input.assignments).map(([ref, spaceID]) => [
            ref,
            typeof spaceID === "string" && ids.has(spaceID) ? spaceID : DEFAULT_SPACE_ID,
          ]),
        )
      : {}
  return { items: withDefault, assignments }
}

export function repairSpacesView(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { active: DEFAULT_SPACE_ID, sidebarOpened: true }
  }
  const input = value as Partial<SpacesView>
  return {
    active: typeof input.active === "string" ? input.active : DEFAULT_SPACE_ID,
    sidebarOpened: typeof input.sidebarOpened === "boolean" ? input.sidebarOpened : true,
  }
}
