import { ImageResponse } from "next/og";
import { createElement } from "react";

// Launchers crop maskable icons to their own shape: the background fills the
// square and the letters stay inside the central safe zone (80% circle).
export function GET() {
  return new ImageResponse(
    createElement("div", { style: { display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", background: "#EF4E4A", color: "#FFFFFF", fontSize: 150, fontWeight: 700 } }, "OJ"),
    { width: 512, height: 512 },
  );
}
