// Revision-checked mutations, free of the schema library so content scripts can
// use it: the background validates every command anyway.
import type { LocalCommand } from "../../../../packages/shared/src/local-model"
import type { CommandReply, PublicLocalState } from "../storage/repository"

/** Max re-read + re-dispatch rounds after a revision conflict. */
const MUTATION_MAX_ATTEMPTS = 4

/** Omit must distribute over the LocalCommand union — a plain Omit collapses
 *  discriminated unions to their common keys. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type CommandBody = DistributiveOmit<LocalCommand, "operationId" | "expectedRevision">

/**
 * Read-modify-write a canonical mutation: `build` maps the freshly-read public
 * state to the command body; `operationId` is minted once so a retry after a
 * lost ack replays the stored receipt rather than double-applying. Returns the
 * final CommandReply; callers check `.kind === "committed"`.
 */
export async function runMutation(
  client: {
    readonly readPublic: () => Promise<PublicLocalState>
    readonly dispatch: (command: LocalCommand) => Promise<CommandReply>
  },
  build: (
    state: PublicLocalState,
    stamp: { readonly operationId: string; readonly expectedRevision: number },
  ) => CommandBody | null,
  newOperationId: () => string,
): Promise<CommandReply> {
  const operationId = newOperationId()
  let last: CommandReply = { kind: "revision-conflict", actualRevision: -1, expectedRevision: -1 }
  for (let attempt = 0; attempt < MUTATION_MAX_ATTEMPTS; attempt += 1) {
    const state = await client.readPublic()
    const body = build(state, { operationId, expectedRevision: state.revision })
    if (body === null) return { kind: "mutation-rejected", reason: "no-change" }
    const reply = await client.dispatch({
      ...body,
      operationId,
      expectedRevision: state.revision,
    } as LocalCommand)
    if (reply.kind !== "revision-conflict") return reply
    last = reply
  }
  return last
}
