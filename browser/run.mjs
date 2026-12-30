import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const directory = mkdtempSync(join(tmpdir(), "cad-consumer-"));
try {
  const tarball = join(directory, "cad.tgz");
  const installed = join(directory, "node_modules/@prism3d/cad");
  mkdirSync(installed, { recursive: true });
  execFileSync("bun", ["pm", "pack", "--ignore-scripts", "--filename", tarball, "--quiet"]);
  execFileSync("tar", ["-xzf", tarball, "--strip-components=1", "-C", installed]);
  copyFileSync("browser/consumer.ts", join(directory, "consumer.ts"));
  execFileSync("bun", ["build", "consumer.ts", "--target=browser", "--outfile=worker.js"], { cwd: directory });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    // Give the module worker a same-origin document without running a web server.
    const origin = "https://consumer.invalid";
    await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.route(`${origin}/worker.js`, route => route.fulfill({ path: join(directory, "worker.js") }));
    await page.goto(`${origin}/`);
    const replies = await page.evaluate(async () => {
      const worker = new Worker("/worker.js", { type: "module" });
      try {
        async function ask(sides) {
          let timeout;
          try {
            return await new Promise((resolve, reject) => {
              timeout = setTimeout(() => reject(new Error(`No reply for ${sides} sides`)), 5000);
              worker.onmessage = (event) => resolve(event.data);
              worker.onerror = (event) => reject(new Error(event.message || "Failed to load worker.js"));
              worker.postMessage(sides);
            });
          } finally {
            clearTimeout(timeout);
          }
        }
        return [await ask(12), await ask(0), await ask(64)];
      } finally {
        worker.terminate();
      }
    });
    assert.deepEqual(replies.map((v) => typeof v === "number" ? v.toFixed(4) : v), ["5.9887", "invalid", "6.1925"]);
    console.log(`Packed CAD reference passed in Chromium ${browser.version()}`);
  } finally {
    await browser.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
