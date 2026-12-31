// Offline experiment, not a viewport extension or a shader supplied by an
// engine. Fixed side view, identity placement, linear Draw along design +X.
export const slots = 24;
export const pixelsPerMm = 160;
export const width = 256, height = 480;

const vertex = `#version 300 es
layout(location=0) in vec3 source;
layout(location=1) in float movable;
uniform vec3 centres[${slots}];
uniform float radius;
uniform float amount;
uniform vec2 focus;
void main() {
  vec3 p = source;
  if (amount > 0.0 && movable > 0.0) {
    float nearest = radius;
    for (int i = 0; i < ${slots}; ++i) {
      nearest = min(nearest, distance(source, centres[i]));
    }
    p.x += amount * movable * (1.0 - nearest / radius);
  }
  vec2 pixel = (p.xz - focus) * ${pixelsPerMm}.0;
  gl_Position = vec4(pixel / vec2(${width / 2}.0, ${height / 2}.0), p.y / 16.0, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
out vec4 color;
void main() { color = vec4(0.13, 0.72, 0.85, 1.0); }`;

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

export function renderer(canvas: HTMLCanvasElement, mesh: Uint8Array, weights: Float32Array, focus: [number, number]) {
  canvas.width = width * 2;
  canvas.height = height;
  const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: true });
  if (!gl) throw Error("WebGL2 unavailable");
  const program = gl.createProgram();
  if (!program) throw Error("No program");
  const buffers: WebGLBuffer[] = [];
  function release() {
    for (const buffer of buffers) gl!.deleteBuffer(buffer);
    gl!.useProgram(null);
    gl!.deleteProgram(program);
  }
  try {
    shader(gl, program, gl.VERTEX_SHADER, vertex);
    shader(gl, program, gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? "Link failed");
    gl.useProgram(program);
    const points = new Float32Array(mesh.buffer, mesh.byteOffset + 8, 3 * weights.length);
    const indices = new Uint32Array(mesh.buffer, points.byteOffset + points.byteLength);
    upload(gl, buffers, points, 0, 3);
    upload(gl, buffers, weights, 1, 1);
    upload(gl, buffers, indices);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.04, 0.08, 0.14, 1);
    gl.uniform2f(gl.getUniformLocation(program, "focus"), ...focus);
    const amount = gl.getUniformLocation(program, "amount");
    const centres = gl.getUniformLocation(program, "centres[0]");
    const radius = gl.getUniformLocation(program, "radius");
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      device: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) as string : "unknown",
      uploadBytes: points.byteLength + indices.byteLength + weights.byteLength,
      release,
      draw(path: Float32Array, radiusMm: number, heightMm: number) {
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform3fv(centres, path);
        gl.uniform1f(radius, radiusMm);
        gl.uniform1f(amount, heightMm);
        gl.viewport(0, 0, width, height);
        gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);
        // The second occurrence shares the exact same GPU buffers.
        gl.uniform1f(amount, 0);
        gl.viewport(width, 0, width, height);
        gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);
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
}
