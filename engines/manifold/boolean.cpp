// Private bridge for the serial 4.0.0 build. One call per disposable worker.
#include <manifold/manifold.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <numeric>
#include <vector>

namespace {
using manifold::Manifold;
using manifold::MeshGL;
namespace la = manifold::la;
constexpr uint32_t inputLimit = 65536;
constexpr uint32_t outputLimit = 262144;
uint8_t left[inputLimit], right[inputLimit], output[outputLimit];
enum Failure { Invalid = -1, Disjoint = -2, Contact = -3, Empty = -4,
               Disconnected = -5, Limit = -6, Failed = -7 };

// Manifold::Decompose groups nested voids with the enclosing solid. This
// adapter instead promises one edge-connected triangle boundary, including
// for subtraction. Count face components using the same edges we validate.
class Boundaries {
  std::vector<uint32_t> parent;
  uint32_t components;

  uint32_t root(uint32_t face) {
    while (parent[face] != face) {
      parent[face] = parent[parent[face]];
      face = parent[face];
    }
    return face;
  }

 public:
  explicit Boundaries(uint32_t count) : parent(count), components(count) {
    std::iota(parent.begin(), parent.end(), 0);
  }

  void join(uint32_t a, uint32_t b) {
    const auto x = root(a), y = root(b);
    if (x == y) return;
    parent[x] = y;
    --components;
  }

  bool single() const { return components == 1; }
};

using Edges = std::map<std::pair<uint32_t, uint32_t>, uint32_t>;

bool indexFaces(const MeshGL& mesh, Edges& edges) {
  for (size_t i = 0; i < mesh.triVerts.size(); i += 3) {
    const auto* face = mesh.triVerts.data() + i;
    for (int j = 0; j < 3; ++j) {
      if (face[j] >= mesh.NumVert()) return false;
      const auto edge = std::make_pair(face[j], face[(j + 1) % 3]);
      if (!edges.emplace(edge, i / 3).second) return false;
    }
    const auto point = [&](int j) {
      const float* p = mesh.vertProperties.data() + 3 * face[j];
      return manifold::vec3(p[0], p[1], p[2]);
    };
    const auto n = la::cross(point(1) - point(0), point(2) - point(0));
    if (la::dot(n, n) == 0) return false;
  }
  return true;
}

int validate(const MeshGL& mesh) {
  Edges edges;
  if (!indexFaces(mesh, edges)) return Invalid;
  Boundaries boundaries(mesh.NumTri());
  for (const auto& [edge, face] : edges) {
    const auto reverse = edges.find({edge.second, edge.first});
    if (reverse == edges.end()) return Invalid;
    boundaries.join(face, reverse->second);
  }
  return boundaries.single() ? 0 : Disconnected;
}

bool inDomain(float value) {
  return std::isfinite(value) && std::abs(value) <= 256;
}

bool readMesh(const uint8_t* data, uint32_t size, MeshGL& mesh) {
  if (size < 8 || size > inputLimit) return false;
  uint32_t counts[2];
  std::memcpy(counts, data, 8);
  const uint64_t vertices = counts[0], triangles = counts[1];
  if (!vertices || !triangles || 8 + 12 * (vertices + triangles) != size)
    return false;
  mesh.vertProperties.resize(3 * vertices);
  mesh.triVerts.resize(3 * triangles);
  std::memcpy(mesh.vertProperties.data(), data + 8, 12 * vertices);
  std::memcpy(mesh.triVerts.data(), data + 8 + 12 * vertices, 12 * triangles);
  return std::all_of(mesh.vertProperties.begin(), mesh.vertProperties.end(), inDomain) &&
         validate(mesh) == 0;
}

bool decode(const uint8_t* data, uint32_t size, Manifold& body) {
  MeshGL mesh;
  if (!readMesh(data, size, mesh)) return false;
  body = Manifold(mesh);
  return body.Status() == Manifold::Error::NoError &&
         body.NumVert() == mesh.NumVert() && body.NumTri() == mesh.NumTri() &&
         body.Volume() > 0;
}

int writeMesh(const MeshGL& mesh) {
  const uint32_t counts[] = {mesh.NumVert(), mesh.NumTri()};
  const auto size = 8 + 12 * (uint64_t(counts[0]) + counts[1]);
  if (size > outputLimit) return Limit;
  if (mesh.numProp != 3 || !mesh.mergeFromVert.empty()) return Failed;
  const int status = validate(mesh);
  if (status != 0) return status == Disconnected ? Disconnected : Failed;
  for (const float v : mesh.vertProperties) {
    if (!std::isfinite(v)) return Failed;
  }
  std::memcpy(output, counts, 8);
  std::memcpy(output + 8, mesh.vertProperties.data(), 12 * counts[0]);
  std::memcpy(output + 8 + 12 * counts[0], mesh.triVerts.data(), 12 * counts[1]);
  return static_cast<int>(size);
}

int encode(const Manifold& body) {
  if (body.Status() != Manifold::Error::NoError) return Failed;
  if (body.IsEmpty()) return Empty;
  if (!(body.Volume() > 0)) return Failed;
  if (body.NumVert() + body.NumTri() > (outputLimit - 8) / 12) return Limit;
  return writeMesh(body.GetMeshGL());
}

int join(const Manifold& a, const Manifold& b) {
  // A single joined output requires a positive-volume intersection.
  const auto overlap = a ^ b;
  if (overlap.Status() != Manifold::Error::NoError) return Failed;
  if (overlap.IsEmpty() || !(overlap.Volume() > 0))
    return a.MinGap(b, 0.001) > 0 ? Disjoint : Contact;
  return encode(a + b);
}
}  // namespace

extern "C" uint8_t* operandA() { return left; }
extern "C" uint8_t* operandB() { return right; }
extern "C" const uint8_t* resultMesh() { return output; }

extern "C" int combine(uint32_t op, uint32_t aBytes, uint32_t bBytes) {
  if (aBytes > inputLimit || bBytes > inputLimit) return Limit;
  Manifold a, b;
  if (!decode(left, aBytes, a) || !decode(right, bBytes, b)) return Invalid;
  if (op == 1) return join(a, b);
  if (op == 2) return encode(a - b);
  if (op == 3) return encode(a ^ b);
  return Failed;
}

#ifndef __EMSCRIPTEN__
// Test runner only: a stream of framed, already placed operands.
static bool processRequest(uint32_t op, uint32_t a, uint32_t b) {
  if (a > inputLimit || b > inputLimit) return false;
  if (std::fread(left, 1, a, stdin) != a || std::fread(right, 1, b, stdin) != b)
    return false;
  const int32_t size = combine(op, a, b);
  if (std::fwrite(&size, sizeof(size), 1, stdout) != 1) return false;
  return size <= 0 || std::fwrite(output, 1, size, stdout) == size_t(size);
}

int main() {
  uint32_t request[3];
  for (;;) {
    const auto read = std::fread(request, 1, sizeof(request), stdin);
    if (read == 0) return std::ferror(stdin) ? 1 : 0;
    if (read != sizeof(request)) return 1;
    if (!processRequest(request[0], request[1], request[2])) return 1;
  }
}
#endif
