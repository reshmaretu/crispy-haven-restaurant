import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

test("readMenu prefers the configured Item Price over Item.standard_rate", async () => {
  const previousUrl = process.env.ERPNEXT_URL;
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    let payload;

    if (url.pathname === "/api/resource/Item") {
      payload = {
        data: [
          {
            item_code: "LISTED-ITEM",
            item_name: "Listed Item",
            item_group: "SIDES & SNACKS",
            standard_rate: 125,
            description: "",
            image: null,
            is_stock_item: 0
          },
          {
            item_code: "FALLBACK-ITEM",
            item_name: "Fallback Item",
            item_group: "SIDES & SNACKS",
            standard_rate: 77,
            description: "",
            image: null,
            is_stock_item: 0
          }
        ]
      };
    } else if (url.pathname === "/api/resource/Bin") {
      payload = { data: [] };
    } else if (url.pathname === "/api/resource/Item%20Price") {
      payload = {
        data: [{ item_code: "LISTED-ITEM", price_list_rate: "123.45" }]
      };
    } else {
      response.writeHead(404);
      response.end();
      return;
    }

    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.ERPNEXT_URL = `http://127.0.0.1:${server.address().port}`;

  try {
    const { readMenu } = await import("./order-service.js");
    const { menu } = await readMenu();
    assert.equal(menu.find((item) => item.id === "LISTED-ITEM").price, 123.45);
    assert.equal(menu.find((item) => item.id === "FALLBACK-ITEM").price, 77);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (previousUrl === undefined) delete process.env.ERPNEXT_URL;
    else process.env.ERPNEXT_URL = previousUrl;
  }
});
