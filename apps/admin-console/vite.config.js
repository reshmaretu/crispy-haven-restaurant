import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const gateway = process.env.KONG_URL || env.KONG_URL;
  if (!gateway) throw new Error("KONG_URL is required. Set it in apps/admin-console/.env to the reachable private Kong proxy URL (normally Laptop C port 8003).");
  let parsed;
  try { parsed = new URL(gateway); } catch { throw new Error("KONG_URL must be an absolute HTTP or HTTPS URL."); }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("KONG_URL must use HTTP or HTTPS.");
  const port = Number(env.VITE_PORT) || 5187;
  return {
    plugins: [react()],
    server: { host: "127.0.0.1", port, strictPort: true, proxy: { "/api": { target: gateway, changeOrigin: true } } },
    preview: { host: "127.0.0.1", port, strictPort: true, proxy: { "/api": { target: gateway, changeOrigin: true } } }
  };
});