// Offline experiment, not a viewport extension or a shader supplied by an
// engine. Fixed side view, identity placement and linear falloff.
import type { Brush } from "@prism3d/cad/sculpt";
import { needsVectors, type Basis, type Tool } from "./draw-basis.ts";
import fragment from "./draw.frag.glsl" with { type: "text" };
import vertexBody from "./draw.vert.glsl" with { type: "text" };

export const slots = 24;
export const width = 256, height = 480;
export const scales = { detail: 160, whole: 12 } as const;
export type Framing = keyof typeof scales;
export type Camera = { focus: [number, number]; framing: Framing };
export type Layout = Framing | "paired";

// Keep the shader's array size and projection in sync with the test oracle.
const vertex = `#version 300 es
const int slots = ${slots};
uniform float pixelsPerMm;
const vec2 halfSize = vec2(${width / 2}.0, ${height / 2}.0);
${vertexBody}`;

function shader(gl: WebGL2RenderingContext, program: WebGLProgram, type: number, text: string) {
  const stage = gl.createShader(type);
  if (!stage) throw Error("No shader");
  try {
    gl.shaderSource(stage, text);
    gl.compileShader(stage);
    if (!gl.getShaderParameter(stage, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(stage) ?? "Shader failed");
    gl.attachShader(program, stage);
  } finally {
    gl.deleteShader(stage);
  }
}

function configure(gl: WebGL2RenderingContext, program: WebGLProgram, brush: Brush) {
  gl.uniform1i(gl.getUniformLocation(program, "flatten"), Number(brush.kind === "flatten"));
  switch (brush.kind) {
    case "draw": gl.vertexAttrib3f(2, ...brush.direction); return brush.heightMm;
    case "grab": gl.vertexAttrib3f(2, ...brush.deltaMm); return 1;
    case "flatten": gl.vertexAttrib3f(2, ...brush.normal); return 1;
    case "inflate": return brush.distanceMm;
    case "deflate": return -brush.distanceMm;
    case "smooth": return 1;
    case "stamp": throw Error("Unsupported display brush");
  }
}

export function drawContext(canvas: HTMLCanvasElement) {
  canvas.width = width * 2;
  canvas.height = height;
  canvas.style.backgroundColor = "#0a1424";
  const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: true });
  if (!gl) throw Error("WebGL2 unavailable");
  return gl;
}

function outsideBits(offset: number, halfExtent: number) {
  if (offset < -halfExtent) return 1;
  if (offset > halfExtent) return 2;
  return 0;
}

// Fixed XZ projection only. Give the float32 shader a pixel of slack.
// A movable vertex gets no outside bits: keep its entire incident star
// for every brush position, even if it starts outside the viewport.
export function displayIndices(
  points: Float32Array, indices: Uint32Array, weights: Float32Array, { focus, framing }: Camera,
) {
  const pixelsPerMm = scales[framing];
  const outside = new Uint8Array(weights.length);
  const halfX = (width / 2 + 1) / pixelsPerMm, halfZ = (height / 2 + 1) / pixelsPerMm;
  for (let i = 0; i < weights.length; i++) {
    if (weights[i] !== 0) continue;
    const x = points[3 * i]! - focus[0], z = points[3 * i + 2]! - focus[1];
    outside[i] = outsideBits(x, halfX) | (outsideBits(z, halfZ) << 2);
  }
  const kept = new Uint32Array(indices.length);
  let count = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    // Only a common outside half-space excludes the whole triangle.
    if (outside[a]! & outside[b]! & outside[c]!) continue;
    kept[count] = a;
    kept[count + 1] = b;
    kept[count + 2] = c;
    count += 3;
  }
  return kept.subarray(0, count);
}

function preparePanes(
  gl: WebGL2RenderingContext, buffers: WebGLBuffer[], points: Float32Array, source: Uint32Array,
  weights: Float32Array, camera: Camera, pass: "display" | "reference", detail?: Camera,
) {
  const start = performance.now();
  const select = (view: Camera) => pass === "display" ? displayIndices(points, source, weights, view) : source;
  const primary = select(camera);
  const secondary = detail && select(detail);
  const cullMs = performance.now() - start;
  const primaryBuffer = upload(gl, buffers, primary);
  const extra = secondary && secondary !== primary
    ? { buffer: upload(gl, buffers, secondary), bytes: secondary.byteLength } : null;
  return {
    primary: { camera, buffer: primaryBuffer, count: primary.length },
    secondary: { camera: detail ?? camera, buffer: extra?.buffer ?? primaryBuffer, count: (secondary ?? primary).length },
    detailFaces: secondary ? secondary.length / 3 : null,
    indexBytes: primary.byteLength + (extra?.bytes ?? 0),
    cullMs,
  };
}

type Pane = ReturnType<typeof preparePanes>["primary"];

export function renderer(
  gl: WebGL2RenderingContext, mesh: Uint8Array, { weights, vectors }: Basis, camera: Camera, { brush, symmetry }: Tool,
  pass: "display" | "reference", detail?: Camera,
) {
  const program = gl.createProgram();
  if (!program) throw Error("No program");
  const buffers: WebGLBuffer[] = [];
  function release() {
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    gl.useProgram(null);
    gl.deleteProgram(program);
  }
  try {
    shader(gl, program, gl.VERTEX_SHADER, vertex);
    shader(gl, program, gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? "Link failed");
    gl.useProgram(program);
    const points = new Float32Array(mesh.buffer, mesh.byteOffset + 8, 3 * weights.length);
    const source = new Uint32Array(mesh.buffer, points.byteOffset + points.byteLength);
    upload(gl, buffers, points, 0, 3);
    upload(gl, buffers, weights, 1, 1);
    if (vectors) upload(gl, buffers, vectors, 2, 3);
    const panes = preparePanes(gl, buffers, points, source, weights, camera, pass, detail);
    const scale = configure(gl, program, brush);
    gl.uniform1i(gl.getUniformLocation(program, "mirrorX"), Number(symmetry === "mirror-x"));
    gl.uniform1i(gl.getUniformLocation(program, "localVector"), Number(needsVectors(brush.kind)));
    gl.enable(gl.DEPTH_TEST);
    // Transparent clear: read coverage from alpha, never from lighting.
    gl.clearColor(0, 0, 0, 0);
    gl.disable(gl.DITHER);
    const focus = gl.getUniformLocation(program, "focus");
    const density = gl.getUniformLocation(program, "pixelsPerMm");
    const amount = gl.getUniformLocation(program, "amount");
    const centres = gl.getUniformLocation(program, "centres[0]");
    const radius = gl.getUniformLocation(program, "radius");
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    function pane(side: number, { camera: view, buffer, count }: Pane, strength: number) {
      gl.uniform1f(amount, strength * scale);
      gl.uniform2f(focus, ...view.focus);
      gl.uniform1f(density, scales[view.framing]);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.viewport(side * width, 0, width, height);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
    }
    return {
      device: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) as string : "unknown",
      drawnFaces: panes.primary.count / 3, detailFaces: panes.detailFaces, cullMs: panes.cullMs,
      uploadBytes: points.byteLength + weights.byteLength + (vectors?.byteLength ?? 0) + panes.indexBytes,
      release,
      draw(path: Float32Array, radiusMm: number, strength: number) {
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform3fv(centres, path);
        gl.uniform1f(radius, radiusMm);
        pane(0, panes.primary, strength);
        // Without a lens, the second pane is the original untouched occurrence.
        pane(1, panes.secondary, detail ? strength : 0);
        if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error("Draw unavailable");
      },
      // Test instrumentation reads only the 2D colour buffer, not geometry.
      capture(pixels: Uint8Array<ArrayBuffer>) {
        gl.readPixels(0, 0, width * 2, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error("Raster unavailable");
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

function upload(gl: WebGL2RenderingContext, buffers: WebGLBuffer[], data: ArrayBufferView, slot?: number, size = 1) {
  const buffer = gl.createBuffer();
  if (!buffer) throw Error("No draw buffer");
  buffers.push(buffer);
  const target = slot === undefined ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
  gl.bindBuffer(target, buffer);
  gl.bufferData(target, data, gl.STATIC_DRAW);
  if (slot !== undefined) {
    gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(slot);
  }
  return buffer;
}
