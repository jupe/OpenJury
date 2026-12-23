import Link from "next/link";
import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from "react";

const shield = "M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3Z";
const person = "M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0";

const paths = {
  edit: "M16.9 3.6a2 2 0 0 1 2.8 2.8L8 18.1 4 19l.9-4L16.9 3.6Z",
  remove: "M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v6m4-6v6",
  save: "m5 12.5 4.5 4.5L19 7.5",
  cancel: "M6 6l12 12M18 6 6 18",
  admin: `${shield}m-3.5 8.5 2.5 2.5 4.5-4.5`,
  member: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0",
  promote: `${shield}M12 9v6m-3-3h6`,
  demote: `${shield}M9 12h6`,
  removeMember: `${person}M16 11h6`,
  invite: `${person}M19 8v6m-3-3h6`,
  pending: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
  copy: "M9 9h11v11H9ZM15 9V4H4v11h5",
  manage: "M4 6h9m4 0h3M15 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM4 12h3m4 0h9M9 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM4 18h11m4 0h1M17 16a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z",
  trophy: "M8 4h8v5a4 4 0 0 1-8 0V4ZM8 6H5v1a3 3 0 0 0 3 3m8-4h3v1a3 3 0 0 1-3 3m-4 3v4m-4 3h8",
  // An entry in a frame: participants take part with an entry. Not a pencil,
  // which reads as "edit".
  participant: "M4 5h16v14H4ZM4 16l4.5-4.5 4 4 2-2L20 19M15.5 9.5h.01",
  audience: "m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8L12 3Z",
  swap: "M4 7h16l-4-4M20 17H4l4 4",
  camera: "M4 8h3l2-3h6l2 3h3v11H4ZM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z",
  addImage: "M20 13v6H4V5h9M4 16l4.5-4.5 4 4 2-2L20 19M17 3v6m-3-3h6",
  signOut: "M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3.5 9h17M3.5 15h17M12 3c2.3 2.5 3.5 5.5 3.5 9s-1.2 6.5-3.5 9c-2.3-2.5-3.5-5.5-3.5-9s1.2-6.5 3.5-9Z",
  // A phone: OpenJury used as an installed app.
  app: "M7 2.5h10v19H7ZM11 18h2",
  chevronRight: "m9 6 6 6-6 6",
  addLink: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-.8.8M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l.8-.8",
  advance: "M4 12h16m-6-6 6 6-6 6",
  retry: "M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1",
  disqualify: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM6 6l12 12",
  reinstate: "M9 4 4 9l5 5M4 9h10a6 6 0 0 1 0 12",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12",
  share: "M12 3v12M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7",
  key: "M15 9a4 4 0 1 0-3.9 4.9L9 16H7v2H5v2H3v-3l6.1-6.1A4 4 0 0 0 15 9Zm1-1h.01",
  view: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  // A dashboard gauge: managing a competition mostly means following its progress.
  gauge: "M5.6 18.4a9 9 0 1 1 12.8 0M12 12l3.5-3.5M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  // Two people: everyone taking part in a competition.
  people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9a6 6 0 0 1 12 0M15.5 4.3a3.5 3.5 0 0 1 0 6.4M17.5 14.3A6 6 0 0 1 21 20",
  // A stack of pictures: the submitted entries.
  images: "M8 8h12v11H8ZM5 16V5h12M8 16.5l3.5-3.5 3 3 1.5-1.5 4 4M15.5 11.5h.01",
  settings: "M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  // Phase changes: start the next phase, or lock what can no longer change.
  play: "M7 4.5v15L19 12 7 4.5Z",
  lock: "M5.5 11h13v10h-13ZM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11",
  // A ticked ballot: voting is under way.
  ballot: "M4 4h16v16H4ZM8 12.5l2.5 2.5L16 9.5",
  // A slip going into a ballot box: one person's vote, done or not (the ticked ballot would read as done).
  vote: "M3 13h18v8H3ZM7 13V3h10v10M10 7h4",
  // A dash: nothing there.
  none: "M6 12h12",
  // An "i" in a circle: instructions and other details.
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5.5M12 7.5h.01",
  // A clock: time left before a deadline.
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
  // A tick in a circle: done, such as a submitted entry.
  done: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 12.5l2.7 2.7L16 9.8",
  // A page of text: a text entry.
  text: "M6 3h9l3 3v15H6ZM9 10h6M9 14h6M9 18h4",
};

export type IconName = keyof typeof paths;

/** A decorative 20px line icon; give the surrounding control or image its accessible name. */
export function Icon({ name, className = "size-5" }: { name: IconName; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d={paths[name]} />
    </svg>
  );
}

const baseClass = "icon-button inline-flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50";

// With a visible label: the same 48px height, sized to its text, outlined so it reads as a button.
const labelledClass = "icon-button inline-flex h-12 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-indigo-600";

const tones = {
  neutral: "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
  danger: "text-red-700 hover:bg-red-50",
  primary: "bg-ribbon text-white hover:bg-ribbon-hover active:bg-ribbon-active",
};

/** A compact square button showing only an icon. Requires an aria-label, also shown as a tooltip unless a title is given. */
export default function IconButton({
  icon,
  tone = "neutral",
  className = "",
  type = "button",
  title,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { "aria-label": string; icon: IconName; tone?: keyof typeof tones }) {
  return (
    <button
      type={type}
      title={title ?? props["aria-label"]}
      className={`${baseClass} ${tones[tone]} ${className}`}
      {...props}
    >
      <Icon name={icon} />
    </button>
  );
}

/**
 * A navigation link that looks like an IconButton. Requires an aria-label, also shown as a tooltip.
 * With a label, the text shows beside the icon; the aria-label should then start with that text.
 */
export function IconLink({
  icon,
  tone = "neutral",
  label,
  className = "",
  ...props
}: ComponentProps<typeof Link> & { "aria-label": string; icon: IconName; tone?: keyof typeof tones; label?: ReactNode }) {
  if (label) {
    return (
      <Link className={`${labelledClass} ${tones[tone]} ${className}`} {...props}>
        <Icon name={icon} />
        <span>{label}</span>
      </Link>
    );
  }
  return (
    <Link title={props["aria-label"]} className={`${baseClass} ${tones[tone]} ${className}`} {...props}>
      <Icon name={icon} />
    </Link>
  );
}
