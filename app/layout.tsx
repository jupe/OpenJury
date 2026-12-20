import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import Layout from "@/components/Layout";
import { LocaleProvider } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import "./globals.css";

// Headings use Bricolage Grotesque, self-hosted (Latin, variable weight, ~40 KB).
const bricolage = localFont({
  src: "../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2",
  weight: "200 800",
  variable: "--font-bricolage",
  display: "swap",
});

export const metadata: Metadata = {
  title: "OpenJury",
  description: "A multi-tenant competition and blind-voting platform.",
  appleWebApp: { capable: true, title: "OpenJury", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#F4F6FB",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={bricolage.variable}>
      <body>
        <Script src="/runtime-config.js" strategy="beforeInteractive" />
        <LocaleProvider><ThemeProvider><Layout>{children}</Layout></ThemeProvider></LocaleProvider>
      </body>
    </html>
  );
}
