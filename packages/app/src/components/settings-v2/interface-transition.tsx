import { Tag } from "@opencode-ai/ui/v2/badge-v2"
import { ButtonV2 } from "@opencode-ai/ui/v2/button-v2"
import { SelectV2 } from "@opencode-ai/ui/v2/select-v2"
import type { LayoutVariant } from "@/context/settings"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"

type LayoutOption = {
  value: LayoutVariant
  label: string
}

export function LayoutTransitionSelect(props: {
  title: string
  badge: string
  description: string
  value: LayoutVariant
  includeLegacy: boolean
  onChange: (value: LayoutVariant) => void
}) {
  const options = (): LayoutOption[] => [
    ...(props.includeLegacy ? [{ value: "legacy" as const, label: "Classic" }] : []),
    { value: "current", label: "Tabs" },
    { value: "flat-sidebar", label: "Flat sidebar" },
  ]

  return (
    <div class="settings-v2-section">
      <div class="settings-v2-interface-feature">
        <SettingsListV2>
          <SettingsRowV2
            title={
              <span class="flex items-center gap-2">
                {props.title}
                <Tag variant="accent">{props.badge}</Tag>
              </span>
            }
            description={props.description}
          >
            <div data-action="settings-new-layout-designs">
              <SelectV2
                appearance="inline"
                options={options()}
                current={options().find((option) => option.value === props.value)}
                value={(option) => option.value}
                label={(option) => option.label}
                placement="bottom-end"
                gutter={6}
                onSelect={(option) => option && props.onChange(option.value)}
              />
            </div>
          </SettingsRowV2>
        </SettingsListV2>
      </div>
    </div>
  )
}

export function LayoutRetirementNotice(props: {
  title: string
  description: string
  dismiss: string
  onDismiss: () => void
}) {
  return (
    <div class="settings-v2-section">
      <SettingsListV2>
        <SettingsRowV2 title={props.title} description={props.description}>
          <ButtonV2 size="small" variant="ghost-muted" onClick={props.onDismiss}>
            {props.dismiss}
          </ButtonV2>
        </SettingsRowV2>
      </SettingsListV2>
    </div>
  )
}
