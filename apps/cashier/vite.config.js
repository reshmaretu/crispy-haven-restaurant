import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const kongUrl = process.env.KONG_URL || env.KONG_URL || "http://localhost:8003";
  const cashierPublicUrl = process.env.VITE_CASHIER_PUBLIC_URL || env.VITE_CASHIER_PUBLIC_URL;
  const cashierPublicHostname = cashierPublicUrl
    ? new URL(cashierPublicUrl).hostname
    : null;
  const port = Number(env.VITE_PORT) || 5184;

  return {
    plugins: [react(), tailwindcss()],
    server: {
      ...(cashierPublicHostname ? { allowedHosts: [cashierPublicHostname] } : {}),
      port,
      strictPort: true,
      host: true,
      proxy: {
        "/api": { target: kongUrl, changeOrigin: true }
      }
    },
    preview: {
      port,
      strictPort: true,
      host: true,
      proxy: {
        "/api": { target: kongUrl, changeOrigin: true }
      }
    }
  };
});
