import type { ReactNode } from "react";
import { topicOf, type Topic } from "@/lib/topics";

/* Hand-drawn line icons on a 48 × 48 grid, stroked in the banner's colour. */
export const icons = {
  camera: <><rect x="5" y="14" width="38" height="26" rx="5" /><path d="M16 14l3-5h10l3 5" /><circle cx="24" cy="27" r="7.5" /><circle cx="36.5" cy="19.5" r="1.2" /></>,
  frame: <><rect x="7" y="9" width="34" height="30" rx="3" /><path d="M11 34l9-10 7 7 4-4 6 7" /><circle cx="30" cy="18" r="3" /></>,
  sparkle: <path d="M24 6v36M8.4 15l31.2 18M8.4 33l31.2-18M20 9l4 4 4-4M20 39l4-4 4 4" />,
  whisk: <><path d="M24 44V30" /><path d="M24 30c-9-4-10-20 0-24 10 4 9 20 0 24z" /><path d="M24 30c-4-6-4-17 0-24M24 30c4-6 4-17 0-24" /></>,
  cupcake: <><path d="M12 24h24l-3 18H15z" /><path d="M10 24c0-7 6-12 14-12s14 5 14 12" /><path d="M24 12c0-3 2-5 4-6" /><path d="M19 28l1 10M24 28v10M29 28l-1 10" /></>,
  rollingPin: <><rect x="12" y="18" width="24" height="12" rx="6" transform="rotate(-30 24 24)" /><path d="M6 35l6-3.5M36 16.5l6-3.5" /></>,
  mic: <><rect x="17" y="5" width="14" height="24" rx="7" /><path d="M11 22c0 8 6 13 13 13s13-5 13-13M24 35v8M17 43h14" /></>,
  note: <><path d="M18 36V10l20-4v26" /><circle cx="13" cy="36" r="5" /><circle cx="33" cy="32" r="5" /></>,
  brackets: <path d="M17 14L7 24l10 10M31 14l10 10-10 10M27 10l-6 28" />,
  laptop: <><rect x="10" y="11" width="28" height="19" rx="2" /><path d="M5 37h38l-3-7H8z" /><path d="M20 34h8" /></>,
  bolt: <path d="M27 5L12 27h11l-3 16 16-23H25z" />,
  scissors: <><circle cx="13" cy="35" r="6" /><circle cx="35" cy="35" r="6" /><path d="M17.5 31L34 7M30.5 31L14 7" /></>,
  yarn: <><circle cx="24" cy="24" r="15" /><path d="M11 18c8 0 18 5 24 16M10 27c9-2 20 1 26 8M17 11c7 3 14 12 16 25M30 10c-3 6-4 16-2 28" /><path d="M38 31c4 3 6 7 5 12" /></>,
  needle: <><path d="M10 40L38 8" /><ellipse cx="35" cy="11.5" rx="1.6" ry="3.6" transform="rotate(41 35 11.5)" /><path d="M36 10c6 6 2 16-6 18s-14 8-10 14" /></>,
  star: <path d="M24 6l5.3 11 12 1.7-8.7 8.5 2 12L24 33.5 13.4 39.2l2-12-8.7-8.5 12-1.7z" />,
  ribbon: <><circle cx="24" cy="18" r="11" /><circle cx="24" cy="18" r="5" /><path d="M17 27l-4 16 6-3 4 5 1-14M31 27l4 16-6-3-4 5-1-14" /></>,
  confetti: <path d="M8 12l5 3M20 6l-1 6M34 8l-3 5M40 20l-6 1M12 30l4-4M26 22l4 4M18 40l3-5M36 36l-5-2M30 44l1-5" />,
  trophy: <><path d="M15 7h18v10a9 9 0 0 1-18 0z" /><path d="M15 10H8v3a7 7 0 0 0 7 7M33 10h7v3a7 7 0 0 1-7 7" /><path d="M24 26v8M17 41h14M19 41l1.5-7h7l1.5 7" /></>,
  people: <><circle cx="18" cy="16" r="6" /><path d="M6 40c0-7 5-12 12-12s12 5 12 12" /><circle cx="33" cy="18" r="5" /><path d="M31 28c6 0 11 4 11 11" /></>,
} satisfies Record<string, ReactNode>;

export type Icon = keyof typeof icons;

/** Each topic's icons, repeated left to right across the strip. */
const sets: Record<Topic, Icon[]> = {
  photography: ["camera", "sparkle", "frame", "sparkle"],
  baking: ["whisk", "cupcake", "rollingPin", "cupcake"],
  music: ["mic", "note", "note", "mic", "note"],
  code: ["brackets", "bolt", "laptop", "bolt"],
  crafts: ["scissors", "yarn", "needle", "yarn"],
  other: ["star", "confetti", "ribbon", "confetti"],
};

/* A hand-placed scatter (x, y, size, rotation) on a 520 × 92 tile, drawn
   twice so wide screens crop the strip on the right, never top and bottom. */
const tile: [number, number, number, number][] = [
  [-6, 22, 44, -8], [50, -4, 32, 0], [92, 30, 40, 6], [146, 46, 24, 0], [180, 8, 38, 10],
  [232, 36, 34, 0], [280, 2, 38, -6], [330, 48, 26, 0], [368, 28, 42, -4], [420, 4, 30, 0], [462, 34, 38, 0],
];
const slots = [...tile, ...tile.map(([x, y, size, rotate]) => [x + 520, y, size, rotate] as const)];

/**
 * A short decorative strip of line drawings for a competition's topic, on
 * the topic's tint. It sits on top of a card or page header; screen readers
 * skip it.
 */
export default function TopicBanner({ topic, className = "" }: { topic: string | null | undefined; className?: string }) {
  const resolved = topicOf(topic);
  const set = sets[resolved];
  return (
    <div aria-hidden="true" data-topic={resolved} className={`topic-banner ${className}`}>
      <svg viewBox="0 0 1040 92" preserveAspectRatio="xMinYMid slice" fill="none" stroke="currentColor"
        strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        {slots.map(([x, y, size, rotate], index) => (
          <g key={index} transform={`translate(${x} ${y}) rotate(${rotate} ${size / 2} ${size / 2}) scale(${size / 48})`}>
            {icons[set[index % set.length]]}
          </g>
        ))}
      </svg>
    </div>
  );
}
