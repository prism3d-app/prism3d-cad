import assert from "node:assert/strict";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Use the verified npm wrapper API, but remove its fallback dynamic loader.
// The worker supplies its statically imported, bounded factory itself.
const [released, generated, vendor] = process.argv.slice(2);
const names = ["types.js", "xcaf-document.js", "svg.js", "png.js", "views.js", "font5x7.js"];
for (const name of names) copyFileSync(join(released, name), join(vendor, name));
const index = readFileSync(join(released, "index.js"), "utf8");
const from = 'const imported = await import("./occt-wasm.js");\n    return imported.default;';
assert.equal(index.split(from).length, 2, "Upstream module loader changed");
writeFileSync(join(vendor, "index.js"), index.replace(from, 'throw new Error("The host must provide the factory");'));
copyFileSync(join(generated, "occt-wasm.js"), join(vendor, "occt-wasm.js"));
