// Build fixture only. Neither an engine ABI nor an extension entry point.
#include <manifold/manifold.h>

#include <cstdint>
#include <cstdio>
#include <cstring>

namespace {
// Two little-endian counts, float32 XYZ triples, then uint32 triangle triples.
std::uint32_t result[4096];
}  // namespace

extern "C" const std::uint32_t* probe() {
  using manifold::Manifold;
  const auto stock = Manifold::Cube({10, 10, 4}).Translate({-5, -5, 0});
  const auto tool = Manifold::Cylinder(6, 3.1, 3.1, {64}).Translate({0, 0, -1});
  const auto part = stock - tool;
  if (part.Status() != Manifold::Error::NoError) return nullptr;

  const auto mesh = part.GetMeshGL();
  const auto points = mesh.vertProperties.size();
  const auto indices = mesh.triVerts.size();
  if (mesh.numProp != 3 || !points || !indices || points + indices + 2 > 4096)
    return nullptr;
  result[0] = mesh.NumVert();
  result[1] = mesh.NumTri();
  std::memcpy(result + 2, mesh.vertProperties.data(), points * sizeof(float));
  std::memcpy(result + 2 + points, mesh.triVerts.data(), indices * sizeof(std::uint32_t));
  return result;
}

#ifndef __EMSCRIPTEN__
int main() {
  const auto* words = probe();
  if (!words) return 1;
  const auto count = 2 + 3 * (words[0] + words[1]);
  return std::fwrite(words, sizeof(*words), count, stdout) == count ? 0 : 1;
}
#endif
