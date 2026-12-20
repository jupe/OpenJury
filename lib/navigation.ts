/**
 * The app's main sections, shared by the phone tab bar and the desktop
 * header links. A page belongs to the section whose `matches` accepts its
 * path, so a competition reached from a group still highlights Competitions.
 */
export type Section = {
  href: string;
  label: string;
  /** SVG path data, drawn with a 1.8 stroke in a 24×24 box. */
  icon: string[];
  matches: (pathname: string) => boolean;
  /** Only in the phone tab bar; the desktop header reaches it through the account menu. */
  phoneOnly?: boolean;
};

export const sections: Section[] = [
  {
    href: "/",
    label: "Home",
    icon: ["m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1V10Z"],
    matches: (pathname) => pathname === "/",
  },
  {
    href: "/competitions",
    label: "Competitions",
    icon: ["M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z", "M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"],
    matches: (pathname) => pathname === "/competitions" || pathname.startsWith("/competition/"),
  },
  {
    href: "/dashboard",
    label: "Groups",
    icon: ["M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1", "M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z", "M22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8"],
    matches: (pathname) => pathname === "/dashboard" || pathname.startsWith("/group/"),
  },
  {
    href: "/profile",
    label: "Profile",
    icon: ["M20 21a8 8 0 0 0-16 0", "M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z"],
    matches: (pathname) => pathname === "/profile",
    phoneOnly: true,
  },
];
