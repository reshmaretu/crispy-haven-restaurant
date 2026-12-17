if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "isolated-adapter-test-only-secret";
}

process.env.CH_DEMO_MODE = "true";
process.env.PAYMENT_DEMO_BASE_URL = "https://cashier-demo.example.test";
