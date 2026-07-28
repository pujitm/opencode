import { createEffect, Suspense, type ParentProps } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { DebugBar } from "@/components/debug-bar"
import { FlatSidebar } from "@/components/flat-sidebar"
import { FlatTabsBridge } from "@/components/flat-tabs-bridge"
import { FlatTitlebar } from "@/components/flat-titlebar"
import { TabsInfoPopup } from "@/components/help-button"
import { setNavigate } from "@/utils/notification-click"
import { setV2Toast, ToastRegion } from "@/utils/toast"

export default function FlatSidebarLayout(props: ParentProps) {
  const navigate = useNavigate()
  setNavigate(navigate)
  const [state] = createStore({ debugTools: false })

  createEffect(() => setV2Toast(true))

  return (
    <div
      class="relative flex-1 min-h-0 min-w-0 flex flex-col select-none bg-v2-background-bg-deep [&_input]:select-text [&_textarea]:select-text [&_[contenteditable]]:select-text"
      style={{
        "--flat-sidebar-width": "clamp(280px, 20vw, 352px)",
        "padding-top": "env(safe-area-inset-top, 0px)",
        "padding-bottom": "env(safe-area-inset-bottom, 0px)",
      }}
      data-layout-variant="flat-sidebar"
    >
      <FlatTabsBridge />
      <FlatTitlebar />
      <main class="flex-1 min-h-0 min-w-0 overflow-hidden flex contain-strict">
        <FlatSidebar />
        <div class="flex-1 min-h-0 min-w-0 p-2 pl-0">
          <div class="h-full min-h-0 min-w-0 overflow-hidden rounded-xl border border-v2-border-border-base bg-v2-background-bg-base flex flex-col">
            <Suspense>{props.children}</Suspense>
          </div>
        </div>
      </main>
      {import.meta.env.DEV && state.debugTools && <DebugBar inline />}
      <TabsInfoPopup />
      <ToastRegion v2 />
    </div>
  )
}
