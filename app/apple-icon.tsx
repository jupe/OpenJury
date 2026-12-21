import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    <div style={{ display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", background: "#EF4E4A", color: "#FFFFFF", fontSize: 70, fontWeight: 700 }}>OJ</div>,
    size,
  );
}
