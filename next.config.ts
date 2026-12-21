import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  webpack(config, { isServer, webpack }) {
    if (!isServer) {
      // PGlite (demo mode) lazily imports node:module only when running under
      // Node; the browser bundle never reaches that branch.
      config.plugins.push(new webpack.IgnorePlugin({ resourceRegExp: /^node:module$/ }));
    }
    return config;
  },
  async headers() {
    return [{
      source: "/sw.js",
      headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    }];
  },
};

export default nextConfig;
