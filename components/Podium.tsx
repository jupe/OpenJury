"use client";

import type { ReactNode } from "react";
import Rosette from "@/components/Rosette";
import { useLocale } from "@/lib/i18n";

export type PodiumPlace = 1 | 2 | 3;

export type PodiumSpot = {
  key: string;
  /** Tied results share a place, so this need not match the spot's position. */
  place: PodiumPlace;
  name: string;
  detail?: ReactNode;
};

export const PODIUM_PLACES = {
  1: { label: "1st place", step: "podium-step-1 h-28", petal: "var(--color-golden)", tail: "var(--color-rosette)" },
  2: { label: "2nd place", step: "podium-step-2 h-20", petal: "#c9cfdd", tail: "var(--color-ribbon)" },
  3: { label: "3rd place", step: "podium-step-3 h-14", petal: "#e0a072", tail: "#1e9e72" },
} as const;

/**
 * A prize rosette for places 1–3, named by its place. The first place gets the
 * one results reveal, which reduced-motion settings turn off.
 */
export function PlaceRosette({ place, className = "h-14 w-11" }: { place: PodiumPlace; className?: string }) {
  const { t } = useLocale();
  const style = PODIUM_PLACES[place];
  return (
    <Rosette petal={style.petal} tail={style.tail} label={t(style.label)}
      className={`shrink-0 ${place === 1 ? "rosette-reveal" : ""} ${className}`}>{place}</Rosette>
  );
}

/** Up to three spots in finishing order, shown left to right as 2nd, 1st, 3rd. */
export default function Podium({ label, spots }: { label: string; spots: PodiumSpot[] }) {
  const { t } = useLocale();
  const slots = [1, 0, 2].map((index) => spots[index]).filter(Boolean);
  return (
    <ol aria-label={label} className="flex items-end justify-center gap-3 pt-2">
      {slots.map((spot) => {
        const place = PODIUM_PLACES[spot.place];
        return (
          <li key={spot.key} className="flex w-full max-w-36 flex-col items-center gap-1 text-center">
            <PlaceRosette place={spot.place} />
            <span className="w-full break-words text-sm font-semibold text-slate-900">{spot.name}</span>
            {spot.detail && <span className="w-full break-words text-xs text-slate-500">{spot.detail}</span>}
            {/* The rosette already names the place for screen readers. */}
            <div aria-hidden="true" className={`flex w-full items-start justify-center rounded-t-lg pt-2 text-xs font-semibold ${place.step}`}>{t(place.label)}</div>
          </li>
        );
      })}
    </ol>
  );
}
