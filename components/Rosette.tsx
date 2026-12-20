import type { ReactNode } from "react";

/** The points of the rosette's scalloped ring, centred on (23, 22). */
const RING = "M23 2.5l3 3.6 4.4-1.7 1.4 4.5 4.6.3-.5 4.7 4 2.4-2.3 4.1 2.3 4.1-4 2.4.5 4.7-4.6.3-1.4 4.5-4.4-1.7-3 3.6-3-3.6-4.4 1.7-1.4-4.5-4.6-.3.5-4.7-4-2.4 2.3-4.1-2.3-4.1 4-2.4-.5-4.7 4.6-.3 1.4-4.5 4.4 1.7z";

/**
 * A prize rosette with two ribbon tails: the OpenJury mark, and later the
 * place markers in results. Decorative unless given a label.
 */
export default function Rosette({
  petal = "var(--color-rosette)",
  tail = "var(--color-golden)",
  className,
  label,
  children,
}: {
  petal?: string;
  tail?: string;
  className?: string;
  label?: string;
  /** Text in the centre, such as a place number. */
  children?: ReactNode;
}) {
  return (
    <svg viewBox="0 0 46 58" className={className} role={label ? "img" : undefined}
      aria-label={label} aria-hidden={label ? undefined : true}>
      <path d="M14 30l-6 26 9-6 5 7 3-25z" fill={tail} />
      <path d="M32 30l6 26-9-6-5 7-3-25z" fill={tail} />
      <circle cx="23" cy="22" r="20" fill={petal} />
      <path d={RING} fill="none" stroke="#fff" strokeWidth="1.6" />
      <circle cx="23" cy="22" r="11" fill="#fff" />
      {children != null && (
        <text x="23" y="27" textAnchor="middle" fontFamily="var(--font-display)" fontWeight="800" fontSize="13" fill={petal === "var(--color-rosette)" ? "#ef4e4a" : "#171a2b"}>{children}</text>
      )}
    </svg>
  );
}
