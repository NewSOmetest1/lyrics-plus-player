/**
 * Canonical track identity shared by the renderer and the Electron main
 * process. Radio queues send `excludeKeys` built here and the recommendation
 * service matches them against the keys it returns; both sides must produce
 * byte-identical strings or already-queued local tracks get suggested again.
 *
 * Kept identical to the historical server-side `trackKey` format so existing
 * discover feedback (`dislikedTrackKeys` / `skippedTrackKeys`) stays valid.
 */

import { artistPhoneticKey } from "./translit.ts";
import { spotifyKey } from "./spotifyMatch.ts";

export function trackIdentityKey(
  id: string | null | undefined,
  title: string,
  artist: string,
): string {
  const spotifyId = typeof id === "string" ? id.trim() : "";
  if (spotifyId) return `spotify:${spotifyId}`;
  const artistKey =
    artistPhoneticKey(artist) || artist.normalize("NFKC").toLocaleLowerCase();
  return `meta:${spotifyKey(title)}|${artistKey}`;
}
