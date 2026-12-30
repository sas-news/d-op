// Transient playback reconciliation for library-scale mutations (Local data
// contract step 6-7): after a committed delete-playlist/replace-library the
// persisted dop_v2_transient.playback pointer may reference a playlist that
// vanished or an index that no longer resolves. The repository clears such a
// dangling pointer so stale playback stops cleanly instead of being resumed
// into a missing playlist; pointers that still resolve are kept untouched.
// Resolution reuses the canonical restore rule (fromTransientPlayback) rather
// than duplicating index/shuffle semantics.
import type { LocalPlaylist, TransientPlayback } from "../../../../packages/shared/src/local-model"
import {
  fromTransientPlayback,
  mutateTransientState,
  withPlayback,
} from "../player/transient-session"
import type { StorageDriver } from "./driver"
import { createTransientStore } from "./transient"

export type TransientReconcileOutcome = "cleared" | "kept" | "no-playback"

export async function reconcileTransientPlayback(
  driver: StorageDriver,
  playlists: readonly LocalPlaylist[],
): Promise<TransientReconcileOutcome> {
  const store = createTransientStore(driver)
  const dangling = (playback: TransientPlayback): boolean => {
    const playlist = playlists.find((candidate) => candidate.id === playback.playlistId)
    return playlist === undefined || fromTransientPlayback(playback, playlist) === null
  }
  const { playback } = await store.read()
  if (playback === undefined) return "no-playback"
  if (!dangling(playback)) return "kept"
  await mutateTransientState(store.read, store.write, (current) =>
    current.playback !== undefined && dangling(current.playback)
      ? withPlayback(current, undefined)
      : current,
  )
  return "cleared"
}
