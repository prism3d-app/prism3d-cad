layout(location=0) in vec3 source;
layout(location=1) in float movable;
uniform vec3 centres[slots];
uniform float radius;
uniform float amount;
uniform vec2 focus;

void main() {
  vec3 p = source;
  if (amount > 0.0 && movable > 0.0) {
    float nearest = radius;
    for (int i = 0; i < slots; ++i) {
      nearest = min(nearest, distance(source, centres[i]));
    }
    p.x += amount * movable * (1.0 - nearest / radius);
  }
  vec2 pixel = (p.xz - focus) * pixelsPerMm;
  gl_Position = vec4(pixel / halfSize, p.y / 16.0, 1.0);
}
