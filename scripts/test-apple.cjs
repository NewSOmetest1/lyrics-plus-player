#!/usr/bin/env node
/**
 * Apple Music provider test for Lyrics+.
 *
 * Usage:
 *   npm run test:apple
 *
 * Fixtures verify the iTunes Search matcher and the TTML -> ELRC fallback.
 * The final check hits the free Lyrically proxy with Blinding Lights, so it
 * needs network access.
 */

const path = require("node:path");
const { app } = require("electron");

const ROOT = path.resolve(__dirname, "..");
const BUNDLE = path.join(
  ROOT,
  "node_modules/.cache/lyrics-plus/lyrics.test.cjs",
);

const color = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  red: "\x1b[31m",
};

function paint(value, style) {
  return `${color[style]}${value}${color.reset}`;
}

let failures = 0;

function check(name, condition, detail = "") {
  if (condition) {
    console.log(
      `  ${paint("PASS", "green")} ${name}${detail ? paint(`  ${detail}`, "dim") : ""}`,
    );
    return true;
  }
  failures += 1;
  console.log(
    `  ${paint("FAIL", "red")} ${name}${detail ? paint(`  ${detail}`, "dim") : ""}`,
  );
  return false;
}

let utils;
try {
  utils = require(BUNDLE).appleTestUtils;
  if (!utils) throw new Error("appleTestUtils is missing from the bundle");
} catch (error) {
  console.error(
    paint(`Cannot load ${BUNDLE}\n${error?.stack ?? error}`, "red"),
  );
  process.exit(1);
}

function fakeStore() {
  const settings = new Map();
  const lyrics = new Map();
  return {
    getSetting(key) {
      return settings.get(key) ?? null;
    },
    setSetting(key, value) {
      settings.set(key, value);
    },
    getLyrics(trackId) {
      return lyrics.get(trackId) ?? [];
    },
    setLyrics(trackId, entries) {
      lyrics.set(trackId, entries);
    },
  };
}

function runFixtures() {
  console.log(paint("\nTimecodes", "bold"));
  check("bare seconds", utils.parseAppleTimecode("1.5") === 1500);
  check("mm:ss.mmm", utils.parseAppleTimecode("1:02.915") === 62915);
  check("hh:mm:ss.mmm", utils.parseAppleTimecode("01:02:03.500") === 3723500);
  check("comma decimals", utils.parseAppleTimecode("1:02,5") === 62500);
  check("garbage is refused", utils.parseAppleTimecode("nope") === null);

  console.log(paint("\niTunes matching", "bold"));
  const track = {
    id: 1,
    path: "",
    title: "Blinding Lights",
    artist: "The Weeknd",
    album: "After Hours",
    albumArtist: "The Weeknd",
    durationMs: 200046,
  };
  const candidates = [
    {
      trackId: 1,
      kind: "song",
      trackName: "Blinding Lights (Remix)",
      artistName: "The Weeknd & ROSALÍA",
      trackTimeMillis: 216123,
    },
    {
      trackId: 2,
      kind: "song",
      trackName: "Blinding Lights",
      artistName: "The Weeknd",
      trackTimeMillis: 200046,
    },
    {
      trackId: 3,
      kind: "song",
      trackName: "Blinding Lights",
      artistName: "Some Cover Band",
      trackTimeMillis: 200000,
    },
    {
      trackId: 4,
      kind: "song",
      trackName: "Blinding Lights - Live",
      artistName: "The Weeknd",
      trackTimeMillis: 200500,
    },
    {
      trackId: 5,
      kind: "music-video",
      trackName: "Blinding Lights",
      artistName: "The Weeknd",
      trackTimeMillis: 200046,
    },
  ];
  const match = utils.selectAppleTrack(candidates, track);
  check("exact studio version wins", match?.trackId === 2, `id ${match?.trackId}`);
  check(
    "remix, cover, live and non-song results are rejected",
    utils.selectAppleTrack(candidates.filter((item) => item.trackId !== 2), track) ===
      null,
  );

  console.log(paint("\nQuery normalization", "bold"));
  check(
    "producer credit is stripped",
    utils.appleQueryTitle("Цунами - prod. by TheMarkuz") === "Цунами",
  );
  check(
    "remix suffix is stripped",
    utils.appleQueryTitle("Tsvety - Opium Remix") === "Tsvety",
  );
  check(
    "decomposed Cyrillic matches precomposed",
    utils.normalizeForMatch("ПЬЕ\u0308Т") === utils.normalizeForMatch("ПЬЁТ"),
  );

  console.log(paint("\nTTML fallback", "bold"));
  const ttml =
    '<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>' +
    '<p begin="1.0" end="3.0"><span begin="1.0" end="1.5">Hello</span> ' +
    '<span begin="1.5" end="2.0">world</span></p>' +
    '<p begin="3.0" end="4.0"><span begin="3.0" end="3.2">Next</span> ' +
    '<span begin="3.2" end="3.5">line</span></p>' +
    "</div></body></tt>";
  const elrc = utils.appleTtmlToLrc(ttml);
  check(
    "spans become word tags",
    typeof elrc === "string" &&
      elrc.includes("[00:01.000]<00:01.000>Hello <00:01.500>world") &&
      elrc.includes("[00:03.000]<00:03.000>Next <00:03.200>line"),
    elrc ? JSON.stringify(elrc.slice(0, 60)) : "no output",
  );
  check(
    "background spans are dropped",
    !utils
      .appleTtmlToLrc(
        '<tt><body><div><p begin="0"><span begin="0">Lead</span>' +
          '<span ttm:role="x-bg"><span begin="0">Background</span></span></p></div></body></tt>',
      )
      ?.includes("Background"),
  );
}

async function runNetwork() {
  console.log(paint("\nFree proxy", "bold"));
  const store = fakeStore();
  const track = {
    id: 1,
    path: "",
    title: "Blinding Lights",
    artist: "The Weeknd",
    album: "After Hours",
    albumArtist: "The Weeknd",
    durationMs: 200046,
  };

  const id = await utils.resolveAppleTrackId(track, store);
  check("catalog search resolves the catalog id", Boolean(id), `id ${id}`);
  if (!id) return;

  const content = await utils.fetchAppleLyricsById(id);
  check(
    "proxy returns word-timed lyrics",
    typeof content === "string" &&
      content.includes("[") &&
      /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/.test(content),
    content ? `${content.split(/\r?\n/).length} lines` : "no output",
  );
  check(
    "second lookup uses the cached id",
    (await utils.resolveAppleTrackId(track, store)) === id,
  );

  console.log(paint("\nCyrillic catalogue fallback", "bold"));
  const token = await utils.scrapeAppleDeveloperToken(store);
  check(
    "web-player developer token is scraped",
    typeof token === "string" && token.length > 100,
  );
  const rows = await utils.appleAmpSearchTracks(
    "CUPSIZE люби меня алина",
    store,
  );
  check(
    "amp-api finds a Cyrillic song",
    rows.some((row) => row.trackId && row.trackName),
    `${rows.length} results`,
  );
  const cyrillicTrack = {
    id: 2,
    path: "",
    title: "люби меня, алина",
    artist: "CUPSIZE",
    album: "",
    albumArtist: null,
    durationMs: 97034,
  };
  const cyrillicId = await utils.resolveAppleTrackId(cyrillicTrack, store);
  check(
    "amp-api resolves a Cyrillic title",
    Boolean(cyrillicId),
    `id ${cyrillicId}`,
  );
  if (cyrillicId) {
    const cyrillicContent = await utils.fetchAppleLyricsById(cyrillicId);
    check(
      "Cyrillic track has timed lyrics",
      typeof cyrillicContent === "string" && cyrillicContent.includes("["),
      cyrillicContent
        ? `${cyrillicContent.split(/\r?\n/).length} lines`
        : "no output",
    );
  }

  console.log(paint("\nProvider pipeline", "bold"));
  const { resolveLyrics } = require(BUNDLE);
  const pipelineStore = fakeStore();
  pipelineStore.setSetting(
    "lyrics_providers",
    JSON.stringify([{ id: "apple", enabled: true }]),
  );
  const pipelineTrack = {
    ...track,
    path: "/tmp/opencode/does-not-exist.mp3",
  };
  const payload = await resolveLyrics(pipelineStore, pipelineTrack, true);
  check(
    "resolveLyrics returns synced Apple lyrics",
    payload.source === "apple" &&
      payload.synced &&
      /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/.test(payload.content),
    `${payload.source}, ${payload.lineCount} lines`,
  );
  check(
    "resolved lyrics are written to the cache",
    pipelineStore
      .getLyrics(pipelineTrack.id)
      .some((entry) => entry.source === "apple" && entry.synced),
  );
}

app.disableHardwareAcceleration();

app
  .whenReady()
  .then(async () => {
    runFixtures();
    try {
      await runNetwork();
    } catch (error) {
      failures += 1;
      console.log(
        `  ${paint("FAIL", "red")} network test crashed: ${error?.message ?? error}`,
      );
    }
    console.log(
      `\n${failures === 0 ? paint("All Apple tests passed.", "green") : paint(`${failures} Apple test(s) failed.`, "red")}\n`,
    );
    app.exit(failures === 0 ? 0 : 1);
  })
  .catch((error) => {
    console.error(paint(`Electron failed to start: ${error?.stack ?? error}`, "red"));
    app.exit(1);
  });
