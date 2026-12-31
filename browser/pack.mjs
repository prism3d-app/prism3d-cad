import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Resolve imports exclusively from an installed tarball, not workspace source.
export function packConsumer(entries, outdir, assets = []) {
  const directory = mkdtempSync(join(tmpdir(), "cad-consumer-"));
  try {
    const tarball = join(directory, "cad.tgz");
    const installed = join(directory, "node_modules/@prism3d/cad");
    mkdirSync(installed, { recursive: true });
    execFileSync("bun", ["pm", "pack", "--ignore-scripts", "--filename", tarball, "--quiet"]);
    execFileSync("tar", ["-xzf", tarball, "--strip-components=1", "-C", installed]);
    for (const file of [...entries, ...assets]) copyFileSync(join("browser", file), join(directory, file));
    execFileSync("bun", ["build", ...entries, "--target=browser", "--outdir", resolve(outdir)], { cwd: directory });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
