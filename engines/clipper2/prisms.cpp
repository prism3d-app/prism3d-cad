// One fixed-grid operation per disposable worker. No Manifold calls.
#include <clipper2/clipper.h>
#include <clipper2/clipper.triangulation.h>
#include <array>
#include <cstdio>
#include <cstring>
#include <map>
#include <set>

namespace {
using namespace Clipper2Lib;
using Vertex = std::array<int64_t, 3>;
using Face = std::array<uint32_t, 3>;
using Edge = std::pair<uint32_t, uint32_t>;
constexpr int grid = 4096;
constexpr unsigned limit = 65536;
uint8_t left[limit], right[limit], output[262144];
enum Failure { Invalid = -1, Disjoint = -2, Contact = -3, Empty = -4,
               Disconnected = -5, Limit = -6, Failed = -7, Unsupported = -8 };

struct Prism {
  int64_t lo = INT64_MAX, hi = INT64_MIN;
  Path64 outline;
};

int64_t side(Point64 a, Point64 b, Point64 p) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

Point64 xy(Vertex p) { return Point64(p[0], p[1]); }

bool convex(const Path64& path) {
  for (size_t i = 0; i < path.size(); ++i) {
    const auto a = path[i], b = path[(i + 1) % path.size()];
    for (const auto q : path)
      if (q != a && q != b && side(a, b, q) <= 0) return false;
  }
  return true;
}

// Recover the top perimeter from the vertical triangles, not from input
// vertex order. Require one strictly convex cycle with no interior vertices.
bool perimeter(const std::vector<Vertex>& points, std::map<unsigned, unsigned> next, Prism& p) {
  if (next.size() * 2 != points.size()) return false;
  const unsigned start = next.begin()->first;
  unsigned current = start;
  do {
    auto it = next.find(current);
    if (it == next.end()) return false;
    p.outline.push_back(xy(points[current]));
    current = it->second;
    next.erase(it);
  } while (current != start);
  return next.empty() && convex(p.outline);
}

int readVertex(const uint8_t* bytes, Vertex& point) {
  for (int k = 0; k < 3; ++k) {
    float x;
    std::memcpy(&x, bytes + k * 4, 4);
    if (!std::isfinite(x)) return Invalid;
    if (std::abs(x) > 256 || std::trunc(x * grid) != x * grid) return Unsupported;
    point[k] = int64_t(x * grid);
  }
  return 0;
}

int checkPairs(const std::set<Vertex>& points, const Prism& p) {
  if (p.lo >= p.hi) return Invalid;
  for (auto v : points) {
    if (v[2] != p.lo && v[2] != p.hi) return Unsupported;
    v[2] = v[2] == p.lo ? p.hi : p.lo;
    if (!points.count(v)) return Unsupported;
  }
  return 0;
}

int readPoints(const uint8_t* bytes, std::vector<Vertex>& points, Prism& p) {
  std::set<Vertex> unique;
  for (auto& point : points) {
    if (int error = readVertex(bytes, point)) return error;
    bytes += 12;
    if (!unique.insert(point).second) return Invalid;
    p.lo = std::min(p.lo, point[2]);
    p.hi = std::max(p.hi, point[2]);
  }
  return checkPairs(unique, p);
}

bool vertical(Vertex a, Vertex b, Vertex c) {
  return xy(a) == xy(b) || xy(a) == xy(c) || xy(b) == xy(c);
}

int faceKind(Vertex a, Vertex b, Vertex c, int64_t top) {
  if (a[2] != b[2] || a[2] != c[2]) return vertical(a, b, c) ? 1 : Unsupported;
  const auto turn = side(xy(a), xy(b), xy(c));
  if (!turn || (turn > 0) != (a[2] == top)) return Invalid;
  return 0;
}

bool addRim(const Face& f, const std::vector<Vertex>& points, int64_t hi,
            std::map<unsigned, unsigned>& next) {
  for (int k = 0; k < 3; ++k) {
    auto u = f[k], v = f[(k + 1) % 3];
    if (points[u][2] == hi && points[v][2] == hi) return next.emplace(v, u).second;
  }
  return true;
}

bool addEdges(const Face& f, size_t n, std::set<Edge>& edges) {
  for (int k = 0; k < 3; ++k) {
    const auto a = f[k], b = f[(k + 1) % 3];
    if (a >= n || a == b || !edges.emplace(a, b).second) return false;
  }
  return true;
}

bool paired(const std::set<Edge>& edges) {
  for (auto [a, b] : edges) if (!edges.count({b, a})) return false;
  return true;
}

int readFaces(const uint8_t* bytes, unsigned count, const std::vector<Vertex>& points, Prism& p) {
  std::set<Edge> edges;
  std::map<unsigned, unsigned> next;
  for (unsigned i = 0; i < count; ++i) {
    Face f;
    std::memcpy(f.data(), bytes + 12 * i, 12);
    if (!addEdges(f, points.size(), edges)) return Invalid;
    int kind = faceKind(points[f[0]], points[f[1]], points[f[2]], p.hi);
    if (kind < 0) return kind;
    if (kind && !addRim(f, points, p.hi, next)) return Invalid;
  }
  if (!paired(edges)) return Invalid;
  return perimeter(points, next, p) ? 0 : Unsupported;
}

int decode(const uint8_t* data, unsigned size, Prism& p) {
  if (size < 8) return Invalid;
  uint32_t n, count;
  std::memcpy(&n, data, 4);
  std::memcpy(&count, data + 4, 4);
  if (n < 4 || size != 8 + 12 * (uint64_t(n) + count)) return Invalid;
  if (n > 128 || count > 252) return Limit;
  std::vector<Vertex> points(n);
  if (int error = readPoints(data + 8, points, p)) return error;
  return readFaces(data + 8 + 12 * n, count, points, p);
}

// Separating axes distinguish zero-volume contact from a gap. Do not
// treat a lost sliver in a clipped path as evidence for either condition.
int separation(const Prism& a, const Prism& b) {
  if (a.hi < b.lo) return Disjoint;
  bool touches = a.hi == b.lo;
  for (size_t i = 0; i < a.outline.size(); ++i) {
    const auto p = a.outline[i], q = a.outline[(i + 1) % a.outline.size()];
    int64_t best = INT64_MIN;
    for (auto v : b.outline) best = std::max(best, side(p, q, v));
    if (best < 0) return Disjoint;
    if (!best) touches = true;
  }
  return touches ? Contact : 0;
}

// Clipper2 rounds intersections to grid points. Refuse a proper crossing
// unless both coordinates are integral before any clipping occurs.
bool exactCrossings(const Path64& a, const Path64& b) {
  for (size_t i = 0; i < a.size(); ++i) {
    const auto p = a[i], q = a[(i + 1) % a.size()];
    for (size_t j = 0; j < b.size(); ++j) {
      const auto u = b[j], v = b[(j + 1) % b.size()];
      const auto x = side(p, q, u), y = side(p, q, v);
      const auto s = side(u, v, p), t = side(u, v, q);
      if ((x < 0) == (y < 0) || (s < 0) == (t < 0)) continue;
      if ((__int128(s) * (q.x - p.x)) % (s - t) ||
          (__int128(s) * (q.y - p.y)) % (s - t)) return false;
    }
  }
  return true;
}

bool onEdge(Point64 p, const Path64& path) {
  for (size_t i = 0; i < path.size(); ++i) {
    const auto a = path[i], b = path[(i + 1) % path.size()];
    if (side(a, b, p) == 0 && (p.x - a.x) * (p.x - b.x) <= 0 &&
        (p.y - a.y) * (p.y - b.y) <= 0) return true;
  }
  return false;
}

// A rounded or dropped intersection can make area conservation alone
// misleading. Every non-original corner must be on both exact outlines.
bool exactVertices(const Paths64& paths, const Path64& a, const Path64& b) {
  for (const auto& path : paths)
    for (const auto& p : path)
      if (std::find(a.begin(), a.end(), p) == a.end() &&
          std::find(b.begin(), b.end(), p) == b.end() &&
          !(onEdge(p, a) && onEdge(p, b))) return false;
  return true;
}

struct Skin {
  std::map<Vertex, uint32_t> ids;
  std::map<Face, Face> faces;
  bool valid = true;

  uint32_t vertex(Point64 p, int64_t z) {
    return ids.emplace(Vertex{p.x, p.y, z}, ids.size()).first->second;
  }

  // Each interior triangle occurs exactly twice with opposite winding.
  void add(uint32_t a, uint32_t b, uint32_t c) {
    Face key{a, b, c};
    std::sort(key.begin(), key.end());
    auto [it, added] = faces.emplace(key, Face{a, b, c});
    if (added) return;
    const auto& previous = it->second;
    for (int i = 0; i < 3; ++i)
      if (previous[i] == a && previous[(i + 1) % 3] != c) valid = false;
    faces.erase(it);
  }

  void extrude(const Path64& triangle, int64_t lo, int64_t hi) {
    Face bottom, top;
    for (int i = 0; i < 3; ++i) {
      bottom[i] = vertex(triangle[i], lo);
      top[i] = vertex(triangle[i], hi);
    }
    add(bottom[0], bottom[2], bottom[1]);
    add(top[0], top[1], top[2]);
    for (int i = 0; i < 3; ++i) {
      const int j = (i + 1) % 3;
      auto a = bottom[i], b = bottom[j], c = top[j], d = top[i];
      // Choose the same diagonal on both sides of each shared rectangle.
      if (a < b) { add(a, b, c); add(a, c, d); }
      else { add(a, b, d); add(b, c, d); }
    }
  }
};

int connected(const std::set<Edge>& edges, size_t count) {
  std::set<uint32_t> reached{0};
  std::vector<unsigned> stack{0};
  while (!stack.empty()) {
    auto v = stack.back();
    stack.pop_back();
    for (auto it = edges.lower_bound({v, 0}); it != edges.end() && it->first == v; ++it) {
      if (reached.insert(it->second).second) stack.push_back(it->second);
    }
  }
  return reached.size() == count ? 0 : Disconnected;
}

int writeMesh(const Skin& skin, const std::map<uint32_t, uint32_t>& compact, const std::vector<Face>& faces) {
  uint32_t counts[] = {uint32_t(compact.size()), uint32_t(faces.size())};
  std::memcpy(output, counts, 8);
  for (auto [point, id] : skin.ids) {
    if (!compact.count(id)) continue;
    float xyz[3];
    for (int k = 0; k < 3; ++k) xyz[k] = float(point[k]) / grid;
    std::memcpy(output + 8 + compact.at(id) * 12, xyz, 12);
  }
  std::memcpy(output + 8 + compact.size() * 12, faces.data(), 12 * faces.size());
  return int(8 + 12 * (compact.size() + faces.size()));
}

int encode(const Skin& skin) {
  if (!skin.valid) return Failed;
  if (skin.faces.empty()) return Empty;
  if (skin.faces.size() > 1024) return Limit;
  std::set<Edge> edges;
  std::map<uint32_t, uint32_t> compact;
  std::vector<Face> faces;
  for (auto [key, f] : skin.faces) {
    for (auto& id : f) id = compact.emplace(id, compact.size()).first->second;
    if (!addEdges(f, compact.size(), edges)) return Failed;
    faces.push_back(f);
  }
  if (!paired(edges)) return Failed;
  if (int error = connected(edges, compact.size())) return error;
  return writeMesh(skin, compact, faces);
}

int checkOverlap(unsigned op, const Prism& a, const Prism& b) {
  const int ab = separation(a, b), ba = separation(b, a);
  if (!ab && !ba) return 1;
  if (op == 1) return ab == Disjoint || ba == Disjoint ? Disjoint : Contact;
  if (op == 3) return Empty;
  return 0;
}

bool include(unsigned op, bool inA, bool inB) {
  if (op == 1) return inA || inB;
  if (op == 2) return inA && !inB;
  return inA && inB;
}

bool triangulate(const Paths64& cell, Paths64& triangles) {
  if (Triangulate(cell, triangles) != TriangulateResult::success) return false;
  for (const auto& tri : triangles)
    if (tri.size() != 3 || Area(tri) <= 0) return false;
  return Area(triangles) == Area(cell);
}

void layers(Skin& skin, const Paths64& triangles, int k, unsigned op, const Prism& a, const Prism& b) {
  std::set<int64_t> levels{a.lo, b.lo, a.hi, b.hi};
  for (auto it = levels.begin(); std::next(it) != levels.end(); ++it) {
    const auto lo = *it, hi = *std::next(it);
    const bool inA = k != 1 && lo >= a.lo && hi <= a.hi;
    const bool inB = k != 0 && lo >= b.lo && hi <= b.hi;
    if (include(op, inA, inB))
      for (const auto& tri : triangles) skin.extrude(tri, lo, hi);
  }
}

// Triangulate each disjoint footprint once. Use that same partition at
// every Z break so adjacent layers share an identical horizontal interface.
int assemble(unsigned op, const Prism& a, const Prism& b, const std::array<Paths64, 3>& cells) {
  Skin skin;
  for (int k = 0; k < 3; ++k) {
    if (cells[k].empty()) continue;
    if (!exactVertices(cells[k], a.outline, b.outline)) return Failed;
    Paths64 triangles;
    if (!triangulate(cells[k], triangles)) return Failed;
    layers(skin, triangles, k, op, a, b);
  }
  return encode(skin);
}

int compose(unsigned op, const Prism& a, const Prism& b) {
  const int overlap = checkOverlap(op, a, b);
  if (overlap < 0) return overlap;
  if (!exactCrossings(a.outline, b.outline)) return Unsupported;
  const Paths64 x{a.outline}, y{b.outline};
  const auto fill = FillRule::NonZero;
  std::array<Paths64, 3> cells{Difference(x, y, fill), Difference(y, x, fill), Intersect(x, y, fill)};
  if (overlap && cells[2].empty()) return Failed;
  if (Area(cells[0]) + Area(cells[2]) != Area(x) ||
      Area(cells[1]) + Area(cells[2]) != Area(y)) return Failed;
  return assemble(op, a, b, cells);
}
}  // namespace

extern "C" uint8_t* operandA() { return left; }
extern "C" uint8_t* operandB() { return right; }
extern "C" const uint8_t* resultMesh() { return output; }
extern "C" int combine(unsigned op, unsigned aBytes, unsigned bBytes) {
  if (op < 1 || op > 3) return Unsupported;
  if (aBytes > limit || bBytes > limit) return Limit;
  Prism a, b;
  if (int error = decode(left, aBytes, a)) return error;
  if (int error = decode(right, bBytes, b)) return error;
  return compose(op, a, b);
}

#ifndef __EMSCRIPTEN__
bool process(uint32_t op, uint32_t a, uint32_t b) {
  if (a > limit || b > limit || std::fread(left, 1, a, stdin) != a ||
      std::fread(right, 1, b, stdin) != b) return false;
  const int32_t size = combine(op, a, b);
  if (std::fwrite(&size, sizeof(size), 1, stdout) != 1) return false;
  return size <= 0 || std::fwrite(output, 1, size, stdout) == size_t(size);
}

int main() {
  uint32_t request[3];
  for (;;) {
    const size_t bytes = std::fread(request, 1, sizeof(request), stdin);
    if (!bytes) return std::ferror(stdin) ? 1 : 0;
    if (bytes != sizeof(request)) return 1;
    if (!process(request[0], request[1], request[2])) return 1;
  }
}
#endif
