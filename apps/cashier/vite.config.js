import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const kongUrl = process.env.KONG_URL || env.KONG_URL;
  if (!kongUrl) {
    throw new Error("KONG_URL is required. Set it in the app .env file to the reachable Crispy Haven Kong proxy URL (port 8003). Do not rely on localhost in a split-machine deployment.");
  }
  let parsedKongUrl;
  try { parsedKongUrl = new URL(kongUrl); } catch { throw new Error(`Invalid KONG_URL: ${kongUrl}`); }
  if (!["http:", "https:"].includes(parsedKongUrl.protocol)) {
    throw new Error("KONG_URL must use http:// or https://.");
  }
  const cashierPublicUrl = process.env.VITE_CASHIER_PUBLIC_URL || env.VITE_CASHIER_PUBLIC_URL;
  const cashierPublicHostname = cashierPublicUrl
    ? new URL(cashierPublicUrl).hostname
    : null;
  const allowedHosts = cashierPublicHostname ? [cashierPublicHostname] : [];
  const port = Number(env.VITE_PORT) || 5184;

  return {
    plugins: [react(), tailwindcss()],
    server: {
      allowedHosts,
      port,
      strictPort: true,
      host: "127.0.0.1",
      proxy: {
        "/api": { target: kongUrl, changeOrigin: true }
      }
    },
    preview: {
      allowedHosts,
      port,
      strictPort: true,
      host: "127.0.0.1",
      proxy: {
        "/api": { target: kongUrl, changeOrigin: true }
      }
    }
  };
});
