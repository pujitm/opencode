import { ServerConnection, useServer } from "@/context/server"
import { useGlobal } from "@/context/global"
import { useLayout } from "@/context/layout"
import { openCodeDraftRef, openCodeSessionRef, useSpaces } from "@/context/spaces"
import { tabKey, useTabs, type SessionTab, type Tab } from "@/context/tabs"
import { normalizeSessionInfo } from "@/utils/session"
import { createEffect, createResource, untrack } from "solid-js"

const taskRef = (tab: Tab) =>
  tab.type === "draft" ? openCodeDraftRef(tab.server, tab.draftID) : openCodeSessionRef(tab.server, tab.sessionId)

export function FlatTabsBridge() {
  const layout = useLayout()
  const global = useGlobal()
  const server = useServer()
  const spaces = useSpaces()
  const tabs = useTabs()

  const [session] = createResource(
    () => {
      const route = layout.route()
      if (route.type !== "session") return
      const key = route.server ?? server.key
      const conn = global.servers.list().find((item) => ServerConnection.key(item) === key)
      return conn ? { route, key, sdk: global.ensureServerCtx(conn).sdk } : undefined
    },
    ({ route, key, sdk }) =>
      sdk.api.session
        .get({ sessionID: route.sessionId })
        .then(normalizeSessionInfo)
        .then((value) => ({ value, key }))
        .catch(() => undefined),
  )

  createEffect(() => {
    const route = layout.route()
    if (!tabs.ready() || route.type !== "session") return
    const key = route.server ?? server.key
    const info = session()
    const sessionID = info?.value.parentID ?? info?.value.id ?? route.sessionId
    const current =
      tabs.store.find(
        (item): item is SessionTab => item.type === "session" && item.server === key && item.sessionId === sessionID,
      ) ?? tabs.addSessionTab({ server: key, sessionId: sessionID })
    if (!current || current.type !== "session") return
    tabs.remember(current)
    if (info?.value) tabs.rememberSessionInfo(current, info.value)
  })

  let previous: Tab[] = []
  let initialized = false
  createEffect(() => {
    if (!tabs.ready() || !spaces.ready()) return
    const next = tabs.store.slice()
    untrack(() => {
      if (!initialized) {
        previous = next
        initialized = true
        return
      }

      for (let index = 0; index < next.length; index += 1) {
        const current = next[index]
        if (!current) continue
        const prior = previous[index]
        if (prior?.type === "draft" && current.type === "session") {
          spaces.transfer(taskRef(prior), taskRef(current))
          continue
        }
        if (previous.some((item) => tabKey(item) === tabKey(current))) continue
        spaces.assign(taskRef(current), spaces.active().id)
      }
      previous = next
    })
  })

  return null
}
