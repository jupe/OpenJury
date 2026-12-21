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
  tulip: <><path d="M24 44V26" /><path d="M15 9l5 5 4-7 4 7 5-5v9a9 9 0 0 1-18 0z" /><path d="M24 38c-2-6-8-9-13-8 1 5 7 9 13 8z" /></>,
  sprout: <><path d="M24 42V24" /><path d="M24 26c0-8-6-12-14-12 0 8 6 12 14 12z" /><path d="M24 22c0-7 5-11 13-11 0 7-5 11-13 11z" /><path d="M14 42h20" /></>,
  butterfly: <><path d="M24 15v21M24 15l-4-7M24 15l4-7" /><path d="M24 22c-4-9-16-12-16-4s9 8 16 4zM24 22c4-9 16-12 16-4s-9 8-16 4z" /><path d="M24 26c-6 0-12 4-10 9s8 1 10-9zM24 26c6 0 12 4 10 9s-8 1-10-9z" /></>,
  raindrop: <path d="M24 7c6 9 10 15 10 21a10 10 0 0 1-20 0c0-6 4-12 10-21z" />,
  sun: <><circle cx="24" cy="24" r="8" /><path d="M24 6v6M24 36v6M6 24h6M36 24h6M11.3 11.3l4.2 4.2M32.5 32.5l4.2 4.2M11.3 36.7l4.2-4.2M32.5 15.5l4.2-4.2" /></>,
  wave: <path d="M4 20c5-5 9-5 14 0s9 5 14 0 9-5 14 0M4 30c5-5 9-5 14 0s9 5 14 0 9-5 14 0" />,
  iceCream: <><path d="M15 22l9 22 9-22" /><path d="M13 22c0-7 5-12 11-12s11 5 11 12z" /><path d="M19 28h10M21 34h6" /></>,
  strawberry: <><path d="M24 15c10 0 15 6 13 13-2 9-8 15-13 15s-11-6-13-15c-2-7 3-13 13-13z" /><path d="M16 12l8 4 8-4M24 15V7" /><path d="M19 24v1M29 24v1M24 30v1M18 33v1M30 33v1" /></>,
  leaf: <><path d="M9 39C9 19 21 9 40 8c0 19-11 31-31 31z" /><path d="M9 39l21-21M20 28h8M25 23v-8" /></>,
  mushroom: <><path d="M7 24c0-9 7-15 17-15s17 6 17 15z" /><path d="M18 24v13a6 6 0 0 0 12 0V24" /><circle cx="17" cy="17" r="1.6" /><circle cx="28" cy="14" r="1.6" /><circle cx="32" cy="20" r="1.2" /></>,
  acorn: <><path d="M11 20h26" /><path d="M11 20c0-6 6-10 13-10s13 4 13 10" /><path d="M14 20c0 12 4 20 10 22 6-2 10-10 10-22" /><path d="M24 10V5" /></>,
  umbrella: <><path d="M6 24a18 18 0 0 1 36 0c-3-3-6-3-9 0-3-3-6-3-9 0-3-3-6-3-9 0-3-3-6-3-9 0z" /><path d="M24 24v14a4 4 0 0 1-8 0M24 6V4" /></>,
  snowflake: <path d="M24 5v38M7.5 14.5l33 19M7.5 33.5l33-19M19 8l5 5 5-5M19 40l5-5 5 5M7 20l7 1 3-7M41 28l-7-1-3 7M7 28l7-1 3 7M41 20l-7 1-3-7" />,
  mitten: <><path d="M16 42V22c0-9 3-15 10-15s10 6 10 13v22z" /><path d="M16 25c-4-3-9-1-9 4s4 7 9 5" /><path d="M16 36h20" /></>,
  pine: <><path d="M24 5l10 13h-6l9 13H11l9-13h-6z" /><path d="M24 31v10" /><path d="M17 41h14" /></>,
  snowman: <><circle cx="24" cy="14" r="7" /><circle cx="24" cy="32" r="11" /><path d="M14 27l-7-5M34 27l7-5M18 8h12M20 8l1-5h6l1 5" /><path d="M24 26v1M24 31v1M24 36v1" /></>,
  christmasTree: <><path d="M24 10l9 11h-5l8 11H12l8-11h-5z" /><path d="M24 32v6M19 40h10" /><path d="M24 2l1.6 3.2 3.4.5-2.5 2.4.6 3.4L24 9.9l-3.1 1.6.6-3.4L19 5.7l3.4-.5z" /></>,
  gift: <><rect x="9" y="20" width="30" height="22" rx="2" /><path d="M7 14h34v6H7zM24 14v28" /><path d="M24 14c-3-6-11-8-11-3s8 3 11 3c3 0 11 2 11-3s-8-3-11 3" /></>,
  bauble: <><circle cx="24" cy="28" r="14" /><rect x="20" y="9" width="8" height="5" rx="1" /><path d="M24 9c0-3 2-5 5-5" /><path d="M11 25c8 4 18 4 26 0" /></>,
  candle: <><rect x="17" y="20" width="14" height="22" rx="2" /><path d="M24 20v-4" /><path d="M24 3c3 4 4 6 4 8.5a4 4 0 0 1-8 0C20 9 21 7 24 3z" /></>,
} satisfies Record<string, ReactNode>;

export type Icon = keyof typeof icons;

/** Each theme's icons, repeated left to right across the strip. */
const sets: Record<Topic, Icon[]> = {
  photography: ["camera", "sparkle", "frame", "sparkle"],
  baking: ["whisk", "cupcake", "rollingPin", "cupcake"],
  music: ["mic", "note", "note", "mic", "note"],
  code: ["brackets", "bolt", "laptop", "bolt"],
  crafts: ["scissors", "yarn", "needle", "yarn"],
  spring: ["tulip", "butterfly", "sprout", "raindrop", "tulip"],
  summer: ["sun", "wave", "iceCream", "strawberry"],
  autumn: ["leaf", "mushroom", "acorn", "umbrella", "leaf"],
  winter: ["snowflake", "mitten", "pine", "snowflake", "snowman"],
  christmas: ["christmasTree", "star", "gift", "bauble", "candle"],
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
