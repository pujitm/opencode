import { describe, expect, test } from "bun:test"
import {
  DEFAULT_SPACE,
  DEFAULT_SPACE_ID,
  openCodeDraftRef,
  openCodeSessionRef,
  repairSpaces,
  repairSpacesView,
} from "./spaces"

describe("spaces persistence repair", () => {
  test("adds the default space to older data", () => {
    const result = repairSpaces({
      items: [{ id: "work", name: "Work", color: "#123456" }],
      assignments: { "codex:1": "work" },
    }) as {
      items: Array<{ id: string }>
      assignments: Record<string, string>
    }

    expect(result.items.map((space) => space.id)).toEqual([DEFAULT_SPACE_ID, "work"])
    expect(result.assignments["codex:1"]).toBe("work")
  })

  test("rehomes assignments whose space no longer exists", () => {
    const result = repairSpaces({
      items: [{ id: DEFAULT_SPACE_ID, name: "Inbox", color: "#7c6df2" }],
      assignments: {
        "codex:1": "deleted",
        "opencode:local:2": DEFAULT_SPACE_ID,
      },
    }) as { items: Array<{ id: string; color: string }>; assignments: Record<string, string> }

    expect(result.assignments).toEqual({
      "codex:1": DEFAULT_SPACE_ID,
      "opencode:local:2": DEFAULT_SPACE_ID,
    })
    expect(result.items[0]?.color).toBe(DEFAULT_SPACE.color)
  })

  test("drops malformed spaces without losing valid ones", () => {
    const result = repairSpaces({
      items: [
        null,
        { id: "personal", name: "Personal", color: "#abcdef" },
        { id: 2, name: "Broken", color: "#000000" },
      ],
      assignments: {},
    }) as { items: Array<{ id: string }> }

    expect(result.items.map((space) => space.id)).toEqual([DEFAULT_SPACE_ID, "personal"])
  })

  test("scopes OpenCode tasks by server and lifecycle", () => {
    expect(openCodeSessionRef("local", "same")).not.toBe(openCodeSessionRef("remote", "same"))
    expect(openCodeDraftRef("local", "same")).not.toBe(openCodeSessionRef("local", "same"))
  })

  test("recovers invalid top-level persistence", () => {
    expect(repairSpaces(null)).toEqual({
      items: [DEFAULT_SPACE],
      assignments: {},
    })
    expect(repairSpacesView(null)).toEqual({
      active: DEFAULT_SPACE_ID,
      sidebarOpened: true,
    })
  })
})
