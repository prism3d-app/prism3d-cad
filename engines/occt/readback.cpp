// Read the exact solids returned by the packed browser adapter, never meshes.
#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <BinTools.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <TopoDS_Shape.hxx>

#include <fstream>
#include <iomanip>
#include <string>

int main(int argc, char** argv) {
  std::ofstream out("measurements.json");
  out << std::setprecision(16) << "{";
  for (int i = 1; i < argc; ++i) {
    TopoDS_Shape solid;
    if (!BinTools::Read(solid, argv[i]) || solid.IsNull() || solid.ShapeType() != TopAbs_SOLID ||
        !BRepCheck_Analyzer(solid).IsValid()) return 1;
    GProp_GProps props;
    BRepGProp::VolumeProperties(solid, props);
    Bnd_Box box;
    BRepBndLib::AddOptimal(solid, box, false, false);
    const auto lo = box.CornerMin(), hi = box.CornerMax();
    const std::string path(argv[i]);
    const auto start = path.rfind('/') + 1;
    const auto name = path.substr(start, path.rfind('.') - start);
    if (name.empty() || name.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") != std::string::npos) return 1;
    if (i > 1) out << ',';
    out << '"' << name << "\":{\"volumeMm3\":" << props.Mass()
        << ",\"bounds\":[" << lo.X() << ',' << lo.Y() << ',' << lo.Z() << ','
        << hi.X() << ',' << hi.Y() << ',' << hi.Z() << "]}";
  }
  out << "}\n";
  out.close();
  return out && argc > 1 ? 0 : 1;
}
