#version 300 es
precision highp float;
in vec3 surfaceMm;
out vec4 color;

void main() {
  // In this XZ view the screen tangent cross product faces the eye (-Y).
  // Differentiate after displacement, in mm, not in scaled clip space.
  vec3 normal = normalize(cross(dFdx(surfaceMm), dFdy(surfaceMm)));
  vec3 key = normalize(vec3(-0.35, -1.0, 0.65));
  float diffuse = 0.5 + 0.5 * dot(normal, key);
  // A fixed grazing highlight reveals small changes of slope on either flank.
  float rim = pow(1.0 - clamp(-normal.y, 0.0, 1.0), 8.0);
  vec3 teal = vec3(0.15, 0.92, 1.0) * (0.17 + 0.65 * diffuse);
  color = vec4(teal + vec3(0.5, 0.36, 0.27) * rim, 1.0);
}
