# Public demo checkout access — Topology B

This is a temporary demonstration path for the **simulated E-Wallet phone page**. It is not a real Maya, GCash, QRPH, bank, or card-provider integration. The page explicitly states that no provider is contacted and no real payment is made.

## Correct traffic path

- Customer phone browser → public HTTPS tunnel → Laptop A Cashier app, local port 5184.
- Laptop A Cashier /api proxy → Laptop C Kong proxy at `192.168.125.248:8003` over the private hotspot/LAN.
- Laptop C Adapter → Laptop B Frappe frontend at `192.168.125.47:8081` over the private hotspot/LAN.

The QR URL is hosted by Cashier on Laptop A. **Do not tunnel Kong, Kong Admin, Adapter, Frappe, MariaDB, or Redis to the public internet.** Customer phones do not need Tailscale to use either public URL.

## Private Laptop A/B/C network

The current deployment uses the existing private Wi-Fi/hotspot LAN for backend-to-backend traffic. Cloudflare Quick Tunnel is the preferred public QR path; Tailscale Funnel is an optional alternate on Laptop A. A private Tailscale mesh between all three laptops is not currently established.

Verified current addresses:

- Laptop A (Wi-Fi): `192.168.125.181`
- Laptop B (Wi-Fi): `192.168.125.47`
- Laptop C (Wi-Fi, supplied by the owner): `192.168.125.248`

Current machine-to-machine configuration:

- Laptop A apps/cashier/.env: `KONG_URL=http://192.168.125.248:8003`
- Laptop C .env: `ERPNEXT_URL=http://192.168.125.47:8081` and `ERPNEXT_FRONTEND_URL=http://192.168.125.47:8081`. Set `APPROVED_IMAGE_PROXY_HOSTNAMES=192.168.125.47` and include port 8081 in `APPROVED_IMAGE_PROXY_PORTS`.
- Laptop B publishes the Frappe frontend on port 8081. It is currently listening on `0.0.0.0:8081`.

Laptop A's `tailscale status` lists A and its Android device, but not B or C. No Tailscale CLI was found on Laptop B. Do not assume or configure private Tailscale IPs for B/C unless the owner later joins those machines to the same tailnet.

Restrict Windows Firewall inbound access to port 8081 on B to C's LAN address `192.168.125.248`, and port 8003 on C to A's LAN address `192.168.125.181`. Do not expose C's Kong Admin API (8004), Adapter (3000), database, or Redis ports. Keep the existing Kong Admin loopback-only setting. The public tunnel must terminate on Laptop A's Cashier page only.

## Public QR URL — Cloudflare Quick Tunnel (preferred)

Cloudflare Quick Tunnel needs no Cloudflare account or paid domain, but it creates a temporary random trycloudflare.com URL, has no uptime guarantee, and its URL changes when the tunnel is restarted.

On Laptop A, run this in a dedicated PowerShell window:

~~~powershell
& 'C:\Program Files (x86)\cloudflared\cloudflared.exe' tunnel --url http://127.0.0.1:5184 --no-autoupdate
~~~

Use the exact random HTTPS URL printed by cloudflared while the process remains running. Do not hard-code the generated hostname in versioned documentation. To use it for QR codes, set VITE_CASHIER_PUBLIC_URL in apps/cashier/.env to that exact URL and rebuild Cashier. The QR base URL is embedded at build time; restarting the tunnel with a new random hostname requires updating the value and rebuilding.

Stop the Quick Tunnel with Ctrl+C in its terminal. Use only one public tunnel at a time. If Cloudflare is selected for the rehearsal, turn off the optional Tailscale Funnel before starting the Cashier preview. Do not create a named Cloudflare Tunnel unless a Cloudflare-managed domain is available.

## Tailscale Funnel — optional alternate

Laptop A's existing Tailscale Serve routes use HTTPS ports 443 and 8443 privately. The demo Funnel therefore uses the separate public HTTPS port **10000**, without replacing those Serve routes.

On Laptop A, the Funnel is configured to forward:

~~~powershell
tailscale funnel --https=10000 --bg --yes 127.0.0.1:5184
tailscale funnel status
~~~

Current QR base URL configured in Laptop A's ignored apps/cashier/.env:

~~~ini
VITE_CASHIER_PUBLIC_URL=https://<your-device>.ts.net:10000
~~~

This URL is stable for this Tailscale device/tailnet while its identity and Funnel configuration remain intact. Funnel requires Tailscale v1.38.3+, MagicDNS, HTTPS certificates, and permission in the tailnet policy. Public access is available to anyone with the URL; Funnel has bandwidth limits. The customer's phone does not need Tailscale.

To disable after the demo:

~~~powershell
tailscale funnel --https=10000 off
~~~

Do not run tailscale funnel reset: that could disturb other configured services.

## Build and serve the phone page

After the selected public URL is final and Laptop C's private Kong address is set in KONG_URL:

~~~powershell
Set-Location C:/web/crispy-haven-restaurant/apps/cashier
npm ci
npm run build
npm run preview -- --host 127.0.0.1 --port 5184 --strictPort
~~~

The preview server must remain running while the tunnel is in use. Cashier preview is explicitly bound to 127.0.0.1 and allows only the configured public hostname; its /api proxy targets the private Kong URL. Vite preview is for the controlled demo only, not a production hosting service. Do not use the Vite development server for the public tunnel.

The phone flow is /pay/<attempt-id>#capability=<attempt-capability>. The page polls the backend and submits only the attempt capability. Backend state determines success/failure. The capability URL is sensitive: do not post it publicly, include it in screenshots, or reuse it after expiry.

## Current Laptop A preparation status

- Laptop A inspection on 2026-12-18 found the `cloudflared` Quick Tunnel process running with origin `http://127.0.0.1:5184`.
- Tailscale Funnel is also configured and active on HTTPS port 10000, forwarding to the same origin. **Do not use both public tunnels simultaneously.** If Cloudflare is selected for the rehearsal, turn off only the Tailscale Funnel 10000 route first (`tailscale funnel --https=10000 off`); do not run `tailscale funnel reset`.
- The current Cashier `.env` has `KONG_URL=http://192.168.125.248:8003` and `VITE_CASHIER_PUBLIC_URL=https://<your-device>.ts.net:10000`. The current production build therefore embeds the Tailscale URL, not a newly generated Cloudflare URL.
- Port 5184 was **not listening** at the time of inspection. Neither public entry currently serves a Cashier page, despite the tunnel processes/routes being active.
- Start the Cashier preview only after Laptop B and C are redeployed and the private API route is verified. For Cloudflare, set the exact generated URL as the build-time QR URL and rebuild Cashier before the rehearsal.

- Laptop B is not visible in A's Tailscale peer list and no Tailscale CLI was found on B; current A/C and C/B traffic uses the private LAN. No access to Laptop C was used.
