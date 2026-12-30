// d-Anime origins and paths, free of imports: content scripts that only need
// these must not pull the schema library into every d-Anime page.

export const SUPPORTED_ORIGINS = [
  "https://animestore.docomo.ne.jp",
  "https://anime.dmkt-sp.jp",
] as const
/** The JSON the native player loads for one episode. Calling it adds the
 *  episode to the viewing history — only for episodes the user asked for. */
export const PART_INFO_PATH = "/animestore/rest/WS010105" as const

export function partInfoUrl(origin: string, partId: string): string {
  return `${origin}${PART_INFO_PATH}?viewType=5&partId=${encodeURIComponent(partId)}`
}

export const PLAYBACK_URL_PATH = "/animestore/sc_d_pc" as const
