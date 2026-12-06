import { useEffect, useState } from "react";

import { backend } from "@/lib/api";
import { cn } from "@/lib/cn";

interface EngineState {
  spotify: boolean;
  collab: boolean;
}

function EngineRow({
  name,
  detail,
  active,
}: {
  name: string;
  detail: string;
  active: boolean;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-white/[0.05] bg-white/[0.02] px-2.5 py-1.5">
      <span
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          active ? "bg-emerald-400/80" : "bg-white/15",
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[10.5px] font-semibold text-white/65">
          {name}
        </span>
        <span className="block truncate text-[9.5px] text-white/25">
          {detail}
        </span>
      </span>
      <span
        className={cn(
          "shrink-0 text-[8.5px] font-bold uppercase tracking-[0.08em]",
          active ? "text-emerald-300/70" : "text-white/20",
        )}
      >
        {active ? "Active" : "Off"}
      </span>
    </div>
  );
}

/**
 * Live view of the engines the Discover graph uses. The taste vector comes
 * from the newest liked tracks and the last 14 days of listening; no extra
 * API key or subscription is required.
 */
export function DiscoverEnginesCard({ open }: { open: boolean }) {
  const [engines, setEngines] = useState<EngineState>({
    spotify: false,
    collab: true,
  });

  useEffect(() => {
    if (!open) return;
    let active = true;
    void (async () => {
      const status = await backend.spotifyStatus().catch(() => null);
      if (!active) return;
      setEngines((state) => ({
        ...state,
        spotify: Boolean(status?.authenticated),
      }));
    })();
    return () => {
      active = false;
    };
  }, [open]);

  const activeEngines = [
    engines.spotify && "Spotify Radio & Mixes",
    engines.spotify && "Partner Graph",
    engines.collab && "Collab Network",
  ].filter((engine): engine is string => Boolean(engine));

  return (
    <div className="space-y-2.5">
      <div className="grid gap-1.5 sm:grid-cols-2">
        <EngineRow
          name="Spotify Radio & Mixes"
          detail="Native radio from your latest likes"
          active={engines.spotify}
        />
        <EngineRow
          name="Partner Graph"
          detail="Related artists + top tracks"
          active={engines.spotify}
        />
        <EngineRow
          name="Collab Network"
          detail="Local co-artist graph"
          active={engines.collab}
        />
      </div>

      <p className="text-[10px] leading-relaxed text-white/25">
        Built from your newest 40 liked tracks and the last 14 days of
        listening. Tracks with fewer than two plays that are not liked do not
        influence the mix. No extra keys or subscriptions.
      </p>
      <p className="text-[10px] font-semibold text-white/40">
        Active engines:{" "}
        <span className="text-white/60">
          {activeEngines.join(" · ") || "None"}
        </span>
      </p>
    </div>
  );
}
