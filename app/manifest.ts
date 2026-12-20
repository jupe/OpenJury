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
      { src: "/icon-192", sizes: "192x192", type: "image/png" },
      { src: "/icon", sizes: "512x512", type: "image/png" },
    ],
  };
}
