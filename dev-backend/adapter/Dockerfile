FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js config.js utils.js date-time.js erpnext.js auth.js frappe-session-store.js request-limits.js validation.js payment-service.js receipt-service.js order-service.js server-helpers.js order-input.js order-view.js payment-idempotency.js payment-lock.js unpaid-order.js receipt-header.js ./
COPY routes/health.js routes/auth.js routes/menu.js routes/orders.js routes/status.js routes/admin.js routes/
EXPOSE 3000
USER node
CMD ["npm", "start"]
