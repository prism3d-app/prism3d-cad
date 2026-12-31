// Read the exact solids returned by the packed browser adapter, never meshes.
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BinTools.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shape.hxx>

#include <algorithm>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <string>
#include <vector>

// Probe the exchanged groove independently of the browser. At one
// quarter of a pitch radially into the wall, each flank is 0.225 pitch
// from its centre. Test both flanks and the land on every turn.
static bool helix(const TopoDS_Shape& solid, int sign, double pitch) {
  BRepClass3d_SolidClassifier classifier(solid);
  const double radius = 3.1 + 0.25 * pitch;
  for (int i = 0; i < 24; ++i) {
    const double fraction = (i + 0.5) / 8;
    const double angle = sign * fraction * 2 * std::acos(-1.0);
    const double x = 36 + radius * std::cos(angle), y = 20 + radius * std::sin(angle);
    for (double offset : {-0.25, -0.20, 0.0, 0.20, 0.25}) {
      if (fraction + offset <= 0 || fraction + offset >= 3) continue;
      const double z = (sign > 0 ? 0 : 8) + sign * pitch * (fraction + offset);
      classifier.Perform(gp_Pnt(x, y, z), 1e-6);
      const auto expected = std::abs(offset) < 0.225 ? TopAbs_OUT : TopAbs_IN;
      if (classifier.State() != expected) return false;
    }
  }
  return true;
}

// Only the bore fixtures: five original vertical walls and two outer
// planes at z=0 and z=8. Include the cut floor, shoulder and groove ends
// when measuring the nearest wall and the deepest cut.
static bool bore(const TopoDS_Shape& solid, const std::string& name, std::ostream& out) {
  std::vector<TopoDS_Shape> walls, skin;
  Bnd_Box cut;
  bool first = true;
  out << ",\"cylinders\":[";
  for (TopExp_Explorer ex(solid, TopAbs_FACE); ex.More(); ex.Next()) {
    const auto& face = TopoDS::Face(ex.Current());
    const BRepAdaptor_Surface surface(face);
    Bnd_Box box;
    BRepBndLib::AddOptimal(face, box, false, false);
    const double lo = box.CornerMin().Z(), hi = box.CornerMax().Z();
    if (surface.GetType() == GeomAbs_Plane) {
      if (hi - lo > 7.999) {
        walls.push_back(face);
        continue;
      }
      if (hi < 1e-5 || lo > 8 - 1e-5) continue;
    }
    skin.push_back(face);
    cut.Add(box);
    if (surface.GetType() != GeomAbs_Cylinder) continue;
    const auto cylinder = surface.Cylinder();
    const auto p = cylinder.Location();
    if (std::abs(cylinder.Axis().Direction().Z()) < 1 - 1e-9) return false;
    if (!first) out << ',';
    first = false;
    out << '[' << p.X() << ',' << p.Y() << ',' << cylinder.Radius() << ',' << lo << ',' << hi << ']';
  }
  if (first || walls.size() != 5) return false;
  double clearance = 100;
  for (const auto& side : walls) {
    for (const auto& face : skin) {
      BRepExtrema_DistShapeShape distance(side, face);
      if (!distance.IsDone()) return false;
      clearance = std::min(clearance, distance.Value());
    }
  }
  out << "],\"wall\":" << clearance << ",\"cutZ\":[" << cut.CornerMin().Z() << ','
      << cut.CornerMax().Z() << ']';
  if (name == "bore-tap-start") return helix(solid, 1, 1);
  if (name == "bore-tap-end") return helix(solid, -1, 1);
  if (name == "bore-tap-edit") return helix(solid, -1, 1.25);
  return true;
}

static bool measure(const char* path, const std::string& name, std::ostream& out) {
  TopoDS_Shape solid;
  if (!BinTools::Read(solid, path) || solid.IsNull() || solid.ShapeType() != TopAbs_SOLID ||
      !BRepCheck_Analyzer(solid).IsValid()) return false;
  GProp_GProps props;
  BRepGProp::VolumeProperties(solid, props);
  Bnd_Box box;
  BRepBndLib::AddOptimal(solid, box, false, false);
  const auto lo = box.CornerMin(), hi = box.CornerMax();
  out << "{\"volumeMm3\":" << props.Mass()
      << ",\"bounds\":[" << lo.X() << ',' << lo.Y() << ',' << lo.Z() << ','
      << hi.X() << ',' << hi.Y() << ',' << hi.Z() << ']';
  if (name.rfind("bore-", 0) == 0 && !bore(solid, name, out)) return false;
  out << '}';
  return true;
}

int main(int argc, char** argv) {
  std::ofstream out("measurements.json");
  out << std::setprecision(16) << "{";
  for (int i = 1; i < argc; ++i) {
    const std::string path(argv[i]);
    const auto start = path.rfind('/') + 1;
    const auto name = path.substr(start, path.rfind('.') - start);
    if (name.empty() || name.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") != std::string::npos) return 1;
    if (i > 1) out << ',';
    out << '"' << name << "\":";
    if (!measure(argv[i], name, out)) return 1;
  }
  out << "}\n";
  out.close();
  return out && argc > 1 ? 0 : 1;
}
