import { useEffect, useMemo, useState } from "react";
import PaletteWorker from "@/lib/coverPalette.worker?worker&inline";
import type { Palette } from "@/types";
import { extractPalette, paletteFromHash } from "@/lib/colors";

/**
 * Palette extraction is expensive: colorthief scans the decoded bitmap and the
 * old hook re-did it for every mount. Cache the result by artwork URL and share
 * in-flight work. Sampling a downscaled canvas was measured to pick different
 * dominant swatches on real covers, which visibly shifted accent colors, so we
 * keep the source artwork as migration left it and only remove repeated work.
 */
const PALETTE_CACHE_LIMIT = 200;

const paletteCache = new Map<string, Palette>();
const pendingPalettes = new Map<string, Promise<Palette | null>>();

let worker: Worker | null = null;
let nextId = 0;
const jobs = new Map<number, (palette: Palette | null) => void>();

function paletteWorker(): Worker {
  if (worker) return worker;
  const instance = new PaletteWorker();
  instance.onmessage = ({ data }: MessageEvent<{ id: number; palette: Palette | null }>) => {
    jobs.get(data.id)?.(data.palette);
    jobs.delete(data.id);
  };
  instance.onerror = instance.onmessageerror = () => {
    instance.terminate();
    worker = null;
    for (const finish of jobs.values()) finish(null);
    jobs.clear();
  };
  worker = instance;
  return instance;
}

async function readPalette(image: HTMLImageElement): Promise<Palette> {
  if (typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(image);
      const palette = await new Promise<Palette | null>((resolve) => {
        const id = ++nextId;
        jobs.set(id, resolve);
        try {
          paletteWorker().postMessage({ id, bitmap }, [bitmap]);
        } catch {
          jobs.delete(id);
          bitmap.close();
          resolve(null);
        }
      });
      if (palette) return palette;
    } catch {
      // Older runtimes may not support worker creation or bitmap transfer.
    }
  }
  return extractPalette(image);
}

function rememberPalette(url: string, palette: Palette): void {
  if (paletteCache.size >= PALETTE_CACHE_LIMIT) {
    const oldest = paletteCache.keys().next().value;
    if (oldest !== undefined) paletteCache.delete(oldest);
  }
  paletteCache.set(url, palette);
}

function loadPalette(url: string): Promise<Palette | null> {
  const cached = paletteCache.get(url);
  if (cached) return Promise.resolve(cached);

  const pending = pendingPalettes.get(url);
  if (pending) return pending;

  const task = new Promise<Palette | null>((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.decoding = "async";

    image.onload = async () => {
      try {
        const palette = await readPalette(image);
        rememberPalette(url, palette);
        resolve(palette);
      } catch {
        // Tainted canvas (remote art without CORS) cannot be sampled.
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = url;
  }).finally(() => {
    pendingPalettes.delete(url);
  });

  pendingPalettes.set(url, task);
  return task;
}

export function useCoverPalette(
  url: string | null,
  seed: string,
  fallbackUrl: string | null = null,
): Palette {
  const fallback = useMemo(() => paletteFromHash(seed), [seed]);
  const [palette, setPalette] = useState<Palette>(fallback);

  useEffect(() => {
    const candidates = [
      ...new Set(
        [url, fallbackUrl].filter((item): item is string => Boolean(item)),
      ),
    ];
    if (candidates.length === 0) {
      setPalette(fallback);
      return;
    }

    // Keep the previous track's palette until the new cover is decoded. A hash
    // fallback in between would flash a random hue before the crossfade. If the
    // preferred source is gone (pruned palette file), try the next artwork
    // before giving up.
    let cancelled = false;
    void loadFirstPalette(candidates).then((next) => {
      if (!cancelled) setPalette(next ?? fallback);
    });

    return () => {
      cancelled = true;
    };
  }, [url, fallbackUrl, fallback]);

  return palette;
}

async function loadFirstPalette(urls: string[]): Promise<Palette | null> {
  for (const url of urls) {
    const palette = await loadPalette(url);
    if (palette) return palette;
  }
  return null;
}
