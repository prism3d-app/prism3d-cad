// Startup instrumentation for the offline fixture. Readback may observe a
// raster but doesn't authorize a geometry result or measure presentation.
import { height, slots, width, type renderer } from "./draw-render.ts";

export const rasterBytes = 8 * width * height;
export type BaselinePolicy = "blocking" | "preview-first";

function fence(gl: WebGL2RenderingContext) {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) throw Error("No raster fence");
  return sync;
}

async function wait(gl: WebGL2RenderingContext, sync: WebGLSync, current: () => boolean) {
  const deadline = performance.now() + 5_000;
  do {
    if (!current()) throw Error("Expired startup raster");
    const status = gl.clientWaitSync(sync, 0, 0);
    if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) return performance.now();
    if (status !== gl.TIMEOUT_EXPIRED) throw Error("Raster fence failed");
    await new Promise<void>(resolve => setTimeout(resolve, 4));
  } while (performance.now() < deadline);
  throw Error("Raster fence timed out");
}

function queuedPixels(gl: WebGL2RenderingContext) {
  const buffer = gl.createBuffer();
  if (!buffer) throw Error("No pack buffer");
  const target = gl.PIXEL_PACK_BUFFER;
  gl.bindBuffer(target, buffer);
  try {
    gl.bufferData(target, rasterBytes, gl.STREAM_READ);
    gl.readPixels(0, 0, 2 * width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    if (gl.getError() !== gl.NO_ERROR) throw Error("Pack readback unavailable");
    const sync = fence(gl);
    return {
      async read(pixels: Uint8Array<ArrayBuffer>, current: () => boolean) {
        await wait(gl, sync, current);
        if (!current()) throw Error("Expired startup raster");
        gl.bindBuffer(target, buffer);
        try {
          gl.getBufferSubData(target, 0, pixels);
          if (gl.getError() !== gl.NO_ERROR) throw Error("Pack download unavailable");
        } finally {
          gl.bindBuffer(target, null);
        }
      },
      release() {
        gl.deleteSync(sync);
        gl.deleteBuffer(buffer);
      },
    };
  } catch (error) {
    gl.deleteBuffer(buffer);
    throw error;
  } finally {
    gl.bindBuffer(target, null);
  }
}

type Draw = ReturnType<typeof renderer>;

function paintOpportunity() {
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(Error("Startup paint opportunity expired"));
    }, 5_000);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  });
}

async function firstPreview(
  gl: WebGL2RenderingContext, draw: Draw, radiusMm: number, path: Float32Array,
  current: () => boolean, afterSubmit?: () => void,
) {
  const edited = new Uint8Array(rasterBytes);
  draw.draw(path, radiusMm, 1);
  const submitted = performance.now();
  // Both variants use the same nonblocking draw fence. Measure it
  // before downloading anything and keep the preview readback separate.
  const ready = fence(gl);
  let preview: ReturnType<typeof queuedPixels> | undefined;
  try {
    preview = queuedPixels(gl);
    gl.flush();
    afterSubmit?.();
    const rasterObserved = await wait(gl, ready, current);
    await preview.read(edited, current);
    return { edited, submitted, rasterObserved, downloaded: performance.now() };
  } finally {
    preview?.release();
    gl.deleteSync(ready);
  }
}

export async function startupRaster(
  gl: WebGL2RenderingContext, draw: Draw, radiusMm: number, path: Float32Array, policy: BaselinePolicy,
  current: () => boolean, afterSubmit?: () => void,
) {
  const base = new Uint8Array(rasterBytes), neutral = new Float32Array(slots * 3);
  let baselineCallMs = 0;
  if (policy === "blocking") {
    draw.draw(neutral, radiusMm, 0);
    const begin = performance.now();
    draw.capture(base);
    baselineCallMs = performance.now() - begin;
  }
  if (!current()) throw Error("Expired startup raster");
  const preview = await firstPreview(gl, draw, radiusMm, path, current, afterSubmit);
  // Don't replace the displayed edited frame with the neutral comparison
  // in the same rendering opportunity. This isn't a presentation timer.
  await paintOpportunity();
  if (!current()) throw Error("Expired startup raster");
  draw.draw(neutral, radiusMm, 0);
  const cleared = queuedPixels(gl);
  try {
    gl.flush();
    const restored = new Uint8Array(rasterBytes);
    await cleared.read(restored, current);
    if (policy === "blocking" && !restored.every((byte, i) => byte === base[i])) throw Error("Startup clear changed baseline");
    return { ...preview, base: restored, baselineCallMs };
  } finally {
    cleared.release();
  }
}
