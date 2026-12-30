import { describe, expect, it } from "vitest"
import { mutateTransientState } from "../../src/player/transient-session"
import { InMemoryStorageDriver } from "../../src/storage/driver"
import {
  createTransientStore,
  emptyTransientState,
  readTransientState,
  writeTransientState,
} from "../../src/storage/transient"

describe("transient storage envelope", () => {
  it("starts without stale legacy window ownership", async () => {
    // Given: only stale legacy playback and window ids.
    const driver = new InMemoryStorageDriver({
      dop_playback: { playlistId: "old", index: 1, windowId: 77 },
      dop_player_window: { id: 77 },
    })

    // When: the typed transient envelope is read.
    const transient = await readTransientState(driver)

    // Then: no legacy owner is activated.
    expect(transient).toEqual(emptyTransientState())
  })

  it("round-trips explicit owner generation data", async () => {
    // Given: a typed owner token and generation.
    const driver = new InMemoryStorageDriver()
    const transient = {
      schemaVersion: 1,
      generation: 4,
      playerWindow: {
        windowId: 88,
        ownerToken: "00000000-0000-4000-8000-000000000088",
        ownerGeneration: 4,
      },
    } as const

    // When: background transient storage persists the envelope.
    await writeTransientState(driver, transient)

    // Then: ownership remains explicit and typed.
    await expect(readTransientState(driver)).resolves.toEqual(transient)
  })

  it("keeps both writers' fields when two surfaces mutate at once", async () => {
    // Given: two store handles on one driver, like a content script and the
    // window manager. When: both read the same generation, then both write.
    const driver = new InMemoryStorageDriver()
    const [page, background] = [createTransientStore(driver), createTransientStore(driver)]
    const ownerToken = "00000000-0000-4000-8000-000000000088"
    await Promise.all([
      mutateTransientState(page.read, page.write, (current) => ({
        ...current,
        opedMode: { active: true, updatedAt: 1 },
      })),
      mutateTransientState(background.read, background.write, (current) => ({
        ...current,
        playerWindow: { windowId: 1, ownerToken, ownerGeneration: 1 },
      })),
    ])

    // Then: neither update is lost.
    expect(await readTransientState(driver)).toMatchObject({
      generation: 2,
      opedMode: { active: true },
      playerWindow: { windowId: 1 },
    })
  })
})
