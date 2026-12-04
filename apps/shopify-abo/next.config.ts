import path from "node:path";
import type { NextConfig } from "next";

/*
 * Eingebettete Shopify-App: Die Seiten laufen im iframe des Shopify-Admins. Die erlaubten
 * Einbetter (frame-ancestors) hängen vom Shop ab und setzt deshalb src/proxy.ts je Anfrage.
 */
const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
