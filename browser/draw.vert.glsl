layout(location=0) in vec3 source;
layout(location=1) in float movable;
layout(location=2) in vec3 coefficient;
uniform vec3 centres[slots];
uniform float radius;
uniform float amount;
uniform bool flatten;
uniform vec2 focus;

void main() {
  vec3 p = source;
  if (amount != 0.0 && movable > 0.0) {
    float nearest = radius;
    vec3 offset = vec3(0);
    for (int i = 0; i < slots; ++i) {
      vec3 delta = source - centres[i];
      float d = length(delta);
      if (d < nearest) {
        nearest = d;
        offset = delta;
      }
    }
    float projection = flatten ? -dot(offset, coefficient) : 1.0;
    p += coefficient * (projection * amount * movable * (1.0 - nearest / radius));
  }
  vec2 pixel = (p.xz - focus) * pixelsPerMm;
  gl_Position = vec4(pixel / halfSize, p.y / 16.0, 1.0);
}
