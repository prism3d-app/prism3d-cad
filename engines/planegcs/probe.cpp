#include "GCS.h"
#include <algorithm>
#include <cstdio>

// Four shared corners, deliberately skewed and the wrong size. The dimensions
// constrain differences, not absolute coordinates. Only the anchor fixes A.
static bool rectangle(double* result, bool anchored) {
    double xy[] = {1, 2, 10, 3, 11, 9, 0, 8};
    double width = 12, height = 5, x = -3, y = 4;
    GCS::Point a(xy, xy + 1), b(xy + 2, xy + 3), c(xy + 4, xy + 5), d(xy + 6, xy + 7);
    GCS::VEC_pD unknowns;
    for (double& value : xy) unknowns.push_back(&value);

    GCS::System system;
    system.addConstraintHorizontal(a, b, 1);
    system.addConstraintVertical(b, c, 2);
    system.addConstraintHorizontal(c, d, 3);
    system.addConstraintVertical(d, a, 4);
    system.addConstraintDifference(a.x, b.x, &width, 5);
    system.addConstraintDifference(a.y, d.y, &height, 6);
    if (anchored) {
        system.addConstraintEqual(a.x, &x, 7);
        system.addConstraintEqual(a.y, &y, 8);
    }
    system.declareUnknowns(unknowns);
    system.initSolution();
    if (system.solve() != GCS::Success) return false;
    system.applySolution();
    result[0] = system.dofsNumber();
    std::copy_n(xy, 8, result + 1);
    return true;
}

extern "C" const double* probe() {
    static double records[18];
    if (!rectangle(records, false) || !rectangle(records + 9, true)) return nullptr;
    return records;
}

#ifndef __EMSCRIPTEN__
int main() {
    const double* records = probe();
    return records && std::fwrite(records, sizeof(double), 18, stdout) == 18 ? 0 : 1;
}
#endif
