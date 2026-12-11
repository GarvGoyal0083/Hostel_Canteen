import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// Origin of the optional Supabase project (only used if configured).
const supabaseOrigin = (() => {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL
      ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin
      : "";
  } catch {
    return "";
  }
})();

/**
 * Content-Security-Policy notes:
 * - script-src 'unsafe-inline': Next.js inline hydration scripts + the theme script in layout.tsx.
 *   'unsafe-eval' only in dev (React Refresh). TensorFlow.js (WebGL backend) does not need eval.
 * - 'wasm-unsafe-eval': TF.js's long.js compiles a tiny WebAssembly helper for 64-bit math.
 *   This allows WebAssembly compilation only, not JavaScript eval.
 * - https://www.gstatic.com: the push service workers (sw.js, firebase-messaging-sw.js)
 *   importScripts() the Firebase compat SDK from there.
 * - https://*.googleapis.com: Firebase Installations + FCM registration (getToken).
 * - img-src https:: product photos may be pasted as any online https:// URL.
 * - data:/blob:: camera captures, scan previews and receipt downloads.
 * - The snack scanner model is served from /models (same origin).
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://www.gstatic.com${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  [
    "connect-src 'self'",
    "https://*.googleapis.com",
    "https://www.gstatic.com",
    supabaseOrigin,
    supabaseOrigin ? supabaseOrigin.replace(/^https:/, "wss:") : "",
    isDev ? "ws: wss:" : "",
  ]
    .filter(Boolean)
    .join(" "),
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self)" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
