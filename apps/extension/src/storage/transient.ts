import { TRANSIENT_STATE_KEY } from "../../../../packages/shared/src/limits"
import {
  type TransientState,
  TransientStateSchema,
} from "../../../../packages/shared/src/local-model"
import type { StorageDriver } from "./driver"

export class MalformedTransientStateError extends Error {
  override readonly name = "MalformedTransientStateError"

  constructor(readonly paths: readonly string[]) {
    super("stored transient state is malformed")
  }
}

export function emptyTransientState(): TransientState {
  return { schemaVersion: 1, generation: 0 }
}

export async function readTransientState(driver: StorageDriver): Promise<TransientState> {
  const stored = await driver.get([TRANSIENT_STATE_KEY])
  const raw = stored[TRANSIENT_STATE_KEY]
  if (raw === undefined) return emptyTransientState()
  const parsed = TransientStateSchema.safeParse(raw)
  if (!parsed.success) {
    throw new MalformedTransientStateError(
      parsed.error.issues.map((issue) => issue.path.map(String).join(".")),
    )
  }
  return parsed.data
}

export async function writeTransientState(
  driver: StorageDriver,
  state: TransientState,
): Promise<void> {
  await driver.set({ [TRANSIENT_STATE_KEY]: TransientStateSchema.parse(state) })
}

export type TransientWriteReply =
  | { readonly kind: "transient-committed"; readonly generation: number }
  | { readonly kind: "transient-conflict"; readonly generation: number }

export type TransientStore = {
  readonly read: () => Promise<TransientState>
  readonly write: (state: TransientState) => Promise<TransientWriteReply>
}

/**
 * The background's only door to the transient envelope. Writes are serialized
 * and accepted only when they build on the current generation, so a content
 * script and the window manager can no longer overwrite each other's fields;
 * mutateTransientState re-reads and retries on a conflict.
 */
/** One queue per driver, so every store handle shares the same order. */
const tails = new WeakMap<StorageDriver, Promise<unknown>>()

export function createTransientStore(driver: StorageDriver): TransientStore {
  return {
    read: () => readTransientState(driver),
    write: (state) => {
      const run = (tails.get(driver) ?? Promise.resolve()).then(
        async (): Promise<TransientWriteReply> => {
          const { generation } = await readTransientState(driver)
          if (state.generation !== generation + 1) return { kind: "transient-conflict", generation }
          await writeTransientState(driver, state)
          return { kind: "transient-committed", generation: state.generation }
        },
      )
      tails.set(
        driver,
        run.catch(() => undefined),
      )
      return run
    },
  }
}
