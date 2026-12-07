import { backend, isElectron } from "@/lib/api";
import { persistRawSetting } from "@/store/settingsStore";

/**
 * Canonical keys for state that used to live in localStorage. Everything here
 * is stored as a string in the single settings.json file owned by the main
 * process, so dev (http://localhost) and the packaged app (file://) share it.
 */
export const PERSISTED_KEYS = {
  playerVolume: "player_volume",
  librarySortMode: "library_sort_mode",
  librarySortReverse: "library_sort_reverse",
  sortLiked: "library_sort_liked",
  sortPlaylist: "library_sort_playlist",
  sortSearchLibrary: "library_sort_search_library",
  sortSearchSpotify: "library_sort_search_spotify",
  uiLeftWidth: "ui_left_width",
  uiRightWidth: "ui_right_width",
  uiLeftCollapsed: "ui_left_collapsed",
  uiRightOpen: "ui_right_open",
  seenReleases: "seen_releases",
  lucidSettings: "lucid_settings",
} as const;

export type PersistedKey = (typeof PERSISTED_KEYS)[keyof typeof PERSISTED_KEYS];

/** Old localStorage names, read once and copied into settings.json. */
const LEGACY_KEYS: Record<PersistedKey, string> = {
  [PERSISTED_KEYS.playerVolume]: "lyricsplus.volume",
  [PERSISTED_KEYS.librarySortMode]: "lyricsplus.trackSortMode",
  [PERSISTED_KEYS.librarySortReverse]: "lyricsplus.trackSortReverse",
  [PERSISTED_KEYS.sortLiked]: "lyricsplus.sort.liked",
  [PERSISTED_KEYS.sortPlaylist]: "lyricsplus.sort.playlist",
  [PERSISTED_KEYS.sortSearchLibrary]: "lyricsplus.sort.search.library",
  [PERSISTED_KEYS.sortSearchSpotify]: "lyricsplus.sort.search.spotify",
  [PERSISTED_KEYS.uiLeftWidth]: "lyricsplus.sidebarWidth",
  [PERSISTED_KEYS.uiRightWidth]: "lyricsplus.rightPanelWidth",
  [PERSISTED_KEYS.uiLeftCollapsed]: "lyricsplus.leftCollapsed",
  [PERSISTED_KEYS.uiRightOpen]: "lyricsplus.rightOpen",
  [PERSISTED_KEYS.seenReleases]: "lyricsplus.releases.seen",
  [PERSISTED_KEYS.lucidSettings]: "lucidSettings",
};

type HydrationListener = (read: (key: PersistedKey) => string | null) => void;

/** Where the last migration came from. Internal, not a user preference. */
const MIGRATION_MARKER = "settings_migrated_origin";
/** Vite dev server origin; its values are newer than an old AppImage copy. */
const DEV_ORIGIN = "http://localhost:1420";

const cache = new Map<PersistedKey, string>();
const listeners = new Set<HydrationListener>();
let loaded = false;
let loadPromise: Promise<void> | null = null;

/** Synchronous read from the hydrated snapshot. */
export function getPersistedSetting(key: PersistedKey): string | null {
  return cache.get(key) ?? null;
}

/**
 * Persist through the same debounced IPC queue as the rest of the settings.
 * The main process coalesces writes and replaces settings.json atomically.
 */
export function setPersistedSetting(key: PersistedKey, value: string): void {
  if (cache.get(key) === value) return;
  cache.set(key, value);
  persistRawSetting(key, value);
}

/**
 * Register a store that needs the persisted values before the first render.
 * Runs immediately when settings are already loaded.
 */
export function onPersistedSettingsLoaded(listener: HydrationListener): void {
  listeners.add(listener);
  if (loaded) listener(getPersistedSetting);
}

function readLegacy(key: PersistedKey): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LEGACY_KEYS[key]);
  } catch {
    return null;
  }
}

function removeLegacy(key: PersistedKey): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LEGACY_KEYS[key]);
  } catch {
    // Storage can be unavailable; migration already reached settings.json.
  }
}

/**
 * Load every persisted preference, copy legacy localStorage values that have
 * no settings.json counterpart yet, and notify stores before React renders.
 */
async function hydrate(): Promise<void> {
  const keys = Object.values(PERSISTED_KEYS);
  const [stored, marker] = await Promise.all([
    Promise.all(keys.map((key) => backend.getSetting(key).catch(() => null))),
    backend.getSetting(MIGRATION_MARKER).catch(() => null),
  ]);

  const origin =
    typeof window !== "undefined"
      ? window.location.protocol === "file:"
        ? "file://"
        : window.location.origin
      : "file://";

  // Dev values are the newest copy in this workspace. If an AppImage migrated
  // its own file:// values first, the next dev launch takes over once.
  const devTakesOver =
    origin === DEV_ORIGIN && marker !== null && marker !== DEV_ORIGIN;

  const migrated: Array<{ key: PersistedKey; value: string }> = [];

  keys.forEach((key, index) => {
    const value = stored[index];
    const hasStored = typeof value === "string" && value.trim() !== "";
    const legacy = readLegacy(key);

    if (hasStored && !devTakesOver) {
      cache.set(key, value);
      // Leave the per-origin legacy copy alone: another origin (dev vs the
      // packaged app) may still hold a newer value if it launches later.
      return;
    }

    if (legacy !== null && legacy.trim() !== "") {
      cache.set(key, legacy);
      if (!hasStored || legacy !== value) {
        migrated.push({ key, value: legacy });
      }
      return;
    }

    if (hasStored) cache.set(key, value);
  });

  let results: PromiseSettledResult<void>[] = [];
  if (migrated.length > 0) {
    results = await Promise.allSettled(
      migrated.map(({ key, value }) => backend.setSetting(key, value)),
    );
  }

  if (marker === null || devTakesOver) {
    await backend.setSetting(MIGRATION_MARKER, origin).catch(() => undefined);
  }

  if (migrated.length > 0 || marker === null || devTakesOver) {
    // Force the debounced main-process write to disk before the legacy copy
    // is considered migrated, so a crash cannot lose the value.
    await backend.flushSettings().catch(() => undefined);
  }

  migrated.forEach(({ key }, index) => {
    // Browser preview has no settings.json; keep the legacy copy there.
    if (isElectron && results[index]?.status === "fulfilled") {
      removeLegacy(key);
    }
  });

  loaded = true;
  for (const listener of listeners) listener(getPersistedSetting);
}

export function loadPersistedSettings(): Promise<void> {
  if (!loadPromise) {
    loadPromise = hydrate().catch((error) => {
      console.error("[settings] persisted settings load failed:", error);
      loaded = true;
    });
  }
  return loadPromise;
}
