import assert from "node:assert/strict";

export async function consumer(browser, { caller, worker, wasm }) {
  const page = await browser.newPage({ offline: true });
  const origin = "https://boolean.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const [name, body] of [["boolean.js", caller], ["boolean-worker.js", worker], ["boolean.wasm", wasm]]) {
    const contentType = name.endsWith(".js") ? "text/javascript" : "application/wasm";
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType, body }));
  }
  await page.goto(`${origin}/`);
  return page;
}

export async function evaluate(page, test, pins, provider) {
  const example = {
    operation: test.operation,
    stockId: test.stockId,
    part: new Uint8Array(test.part),
    tool: new Uint8Array(test.local?.bytes ?? test.tool),
    placement: test.local?.placement ?? { space: "design", units: "mm" },
  };
  const result = await page.evaluate(async ({ pins, example, provider }) => {
    const { exercise } = await import("/boolean.js");
    return exercise(pins, example, provider);
  }, { pins, example, provider });
  assert.equal(result.unchanged, true);
  assert.equal(result.reason, test.reason, `${provider} ${test.operation}: ${result.reason ?? "accepted"}`);
  return result;
}
