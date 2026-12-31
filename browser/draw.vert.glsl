layout(location=0) in vec3 source;
layout(location=1) in float movable;
layout(location=2) in vec3 coefficient;
uniform vec3 centres[slots];
uniform float radius;
uniform float amount;
uniform bool flatten;
uniform bool mirrorX;
uniform bool localVector;
uniform vec2 focus;
out vec3 surfaceMm;

void main() {
  vec3 p = source;
  if (amount != 0.0 && movable > 0.0) {
    // The trial admits only positive-X dabs separated from the mirror
    // plane by more than the radius. At most one envelope can hit.
    bool reflected = mirrorX && source.x < 0.0;
    vec3 orientation = vec3(reflected ? -1.0 : 1.0, 1.0, 1.0);
    vec3 lookup = source * orientation;
    float nearest = radius;
    vec3 offset = vec3(0);
    for (int i = 0; i < slots; ++i) {
      vec3 delta = lookup - centres[i];
      float d = length(delta);
      if (d < nearest) {
        nearest = d;
        offset = delta;
      }
    }
    float projection = flatten ? -dot(offset, coefficient) : 1.0;
    // Normals and smoothing offsets already belong to this source vertex.
    vec3 direction = localVector ? coefficient : coefficient * orientation;
    p += direction * (projection * amount * movable * (1.0 - nearest / radius));
  }
  surfaceMm = p;
  vec2 pixel = (p.xz - focus) * pixelsPerMm;
  gl_Position = vec4(pixel / halfSize, p.y / 16.0, 1.0);
}
