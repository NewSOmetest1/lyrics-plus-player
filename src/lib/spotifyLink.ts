export type SpotifyLinkKind = "track" | "album" | "artist" | "playlist";

export interface ParsedSpotifyLink {
  kind: SpotifyLinkKind;
  id: string;
  url: string;
}

const KINDS: readonly SpotifyLinkKind[] = [
  "track",
  "album",
  "artist",
  "playlist",
];
const FULL_HOSTS = new Set([
  "open.spotify.com",
  "play.spotify.com",
  "www.open.spotify.com",
  "spotify.com",
  "www.spotify.com",
]);
const SHORT_HOSTS = new Set([
  "spotify.link",
  "www.spotify.link",
  "spotify.app.link",
  "spoti.fi",
]);
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;

function isKind(value: string): value is SpotifyLinkKind {
  return (KINDS as readonly string[]).includes(value);
}

function normalizedUrlInput(raw: string): string {
  const input = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return input;
  if (
    /^(?:(?:open|play|www)\.spotify\.com|spotify\.com|spotify\.link|spoti\.fi|spotify\.app\.link)\//i.test(
      input,
    )
  ) {
    return `https://${input}`;
  }
  return input;
}

export function parseSpotifyLink(raw: string): ParsedSpotifyLink | null {
  const input = raw.trim();
  if (!input) return null;

  const uri = /^spotify:(track|album|artist|playlist):([A-Za-z0-9]{22})$/i.exec(
    input,
  );
  if (uri) {
    const kind = uri[1].toLowerCase() as SpotifyLinkKind;
    const id = uri[2];
    return { kind, id, url: `https://open.spotify.com/${kind}/${id}` };
  }
  const legacyPlaylist =
    /^spotify:user:[^:]+:playlist:([A-Za-z0-9]{22})$/i.exec(input);
  if (legacyPlaylist) {
    const id = legacyPlaylist[1];
    return {
      kind: "playlist",
      id,
      url: `https://open.spotify.com/playlist/${id}`,
    };
  }

  let url: URL;
  try {
    url = new URL(normalizedUrlInput(input));
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!FULL_HOSTS.has(url.hostname.toLowerCase())) return null;

  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0]?.toLowerCase().startsWith("intl-")) segments.shift();
  if (segments[0]?.toLowerCase() === "embed") segments.shift();
  const kindRaw = segments[0]?.toLowerCase() ?? "";
  if (!isKind(kindRaw)) return null;
  const id = segments[1] ?? "";
  if (!SPOTIFY_ID.test(id)) return null;
  return {
    kind: kindRaw,
    id,
    url: `https://open.spotify.com/${kindRaw}/${id}`,
  };
}

/** True for full Spotify links and short share links (spotify.link / spoti.fi). */
export function isSpotifyLinkInput(raw: string): boolean {
  const input = raw.trim();
  if (parseSpotifyLink(input)) return true;
  try {
    const url = new URL(normalizedUrlInput(input));
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return SHORT_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
