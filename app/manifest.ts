import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "OpenJury",
    short_name: "OpenJury",
    description: "Kilpailut ja sokkoäänestys yhteisöllesi.",
    lang: "fi",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#F4F6FB",
    theme_color: "#F4F6FB",
    icons: [
      { src: "/icon-192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Shown by Chrome and Samsung Internet in their richer install dialog.
    screenshots: [
      { src: "/screenshots/narrow.png", sizes: "390x844", type: "image/png", form_factor: "narrow", label: "OpenJury puhelimessa" },
      { src: "/screenshots/wide.png", sizes: "1280x800", type: "image/png", form_factor: "wide", label: "OpenJury tietokoneella" },
    ],
  };
}
