// Independent native OCCT reference. All dimensions are millimetres.
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <GProp_GProps.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_Writer.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>

#include <fstream>
#include <iomanip>
#include <stdexcept>

namespace {
TopoDS_Shape cut(const TopoDS_Shape& stock, const TopoDS_Shape& tool) {
  BRepAlgoAPI_Cut operation(stock, tool);
  if (!operation.IsDone() || operation.HasErrors()) throw std::runtime_error("cut");
  return operation.Shape();
}

TopoDS_Shape bracket(const TopoDS_Shape& stock, double length, double radius) {
  const auto notch = BRepPrimAPI_MakeBox(gp_Pnt(4, -1, 4), length, 26, 20).Shape();
  const gp_Ax2 axis(gp_Pnt(length - 12, 12, -1), gp_Dir(0, 0, 1));
  const auto bore = BRepPrimAPI_MakeCylinder(axis, radius, 6).Shape();
  return cut(cut(stock, notch), bore);
}

TopoDS_Shape enclosure(const TopoDS_Shape& stock, double length, double wall) {
  const double width = 24 - 2 * wall;
  if (width <= 0) throw std::invalid_argument("collapsed wall");
  const auto inner = BRepPrimAPI_MakeBox(gp_Pnt(wall, wall, wall),
                                       length - 2 * wall, width, 20).Shape();
  return cut(stock, inner);
}

TopoDS_Shape roundTrip(const TopoDS_Shape& shape, const char* path) {
  STEPControl_Writer writer;
  if (writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone ||
      writer.Write(path) != IFSelect_RetDone)
    throw std::runtime_error("STEP write");
  STEPControl_Reader reader;
  if (reader.ReadFile(path) != IFSelect_RetDone || reader.TransferRoots() != 1)
    throw std::runtime_error("STEP read");
  return reader.OneShape();
}

void measure(std::ostream& out, const TopoDS_Shape& shape) {
  if (!BRepCheck_Analyzer(shape).IsValid()) throw std::runtime_error("invalid shape");
  int solids = 0, faces = 0;
  double radius = 0;
  for (TopExp_Explorer ex(shape, TopAbs_SOLID); ex.More(); ex.Next()) ++solids;
  for (TopExp_Explorer ex(shape, TopAbs_FACE); ex.More(); ex.Next()) {
    ++faces;
    const BRepAdaptor_Surface surface(TopoDS::Face(ex.Current()));
    if (surface.GetType() == GeomAbs_Cylinder) radius = surface.Cylinder().Radius();
  }
  GProp_GProps props;
  BRepGProp::VolumeProperties(shape, props);
  Bnd_Box box;
  BRepBndLib::AddOptimal(shape, box, false, false);
  const auto lo = box.CornerMin(), hi = box.CornerMax();
  out << "{\"solids\":" << solids << ",\"faces\":" << faces
      << ",\"volumeMm3\":" << props.Mass() << ",\"radiusMm\":" << radius
      << ",\"bounds\":[" << lo.X() << ',' << lo.Y() << ',' << lo.Z() << ','
      << hi.X() << ',' << hi.Y() << ',' << hi.Z() << "]}";
}
}  // namespace

int main() {
  std::ofstream out("reference.json");
  out << std::fixed << std::setprecision(6) << "[\n";
  for (int i = 0; i < 2; ++i) {
    const double length = 40 + 8 * i;
    const auto stock = BRepPrimAPI_MakeBox(length, 24, 20).Shape();
    try {
      enclosure(stock, length, 12);
      return 1;
    } catch (const std::invalid_argument&) {
      // Invalid dimensions must not prevent a subsequent valid call.
    }
    const auto part = bracket(stock, length, 3 + i);
    const auto box = enclosure(stock, length, 2 + i);
    if (i) out << ",\n";
    out << "{\"bracket\":";
    measure(out, part);
    out << ",\"bracketStep\":";
    measure(out, roundTrip(part, "bracket.step"));
    out << ",\"enclosure\":";
    measure(out, box);
    out << ",\"enclosureStep\":";
    measure(out, roundTrip(box, "enclosure.step"));
    out << ",\"stock\":";
    measure(out, stock);
    out << '}';
  }
  out << "\n]\n";
  out.close();
  return out ? 0 : 1;
}
