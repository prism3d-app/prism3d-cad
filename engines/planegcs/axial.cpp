#include "GCS.h"
#include <cmath>
#include <cstdio>

// Private bridge: at most 16 XY points and 64 scalar equations.
// Each row is (destination, source, offset), with -1 denoting a fixed datum.
namespace {
double xy[32], rows[64][3], conflicts[64];

bool inRange(double value) {
    return std::abs(value) <= 10000;
}

bool add(GCS::System& system, int index, int count) {
    auto& [to, from, offset] = rows[index];
    if (!(to >= 0 && to < count && to == std::floor(to)) || !inRange(offset)) return false;
    double* target = xy + static_cast<int>(to);
    const int tag = index + 1; // zero and negative tags are reserved
    if (from == -1) {
        system.addConstraintEqual(target, &offset, tag);
        return true;
    }
    if (!(from >= 0 && from < count && from == std::floor(from))) return false;
    const int source = static_cast<int>(from);
    if (from == to || source % 2 != static_cast<int>(to) % 2) return false;
    if (offset == 0) system.addConstraintEqual(xy + source, target, tag);
    else system.addConstraintDifference(xy + source, target, &offset, tag);
    return true;
}
}

extern "C" double* coordinates() { return xy; }
extern "C" double* equations() { return rows[0]; }
extern "C" double* tags() { return conflicts; }

// Nonnegative: remaining DOF. Negative: negated conflict count, or -65 on failure.
extern "C" int solve(int count, int size) {
    if (count < 2 || count > 32 || count % 2 || size < 1 || size > 64) return -65;
    GCS::VEC_pD unknowns;
    for (int i = 0; i < count; ++i) {
        if (!inRange(xy[i])) return -65;
        unknowns.push_back(xy + i);
    }
    GCS::System system;
    for (int i = 0; i < size; ++i) if (!add(system, i, count)) return -65;
    system.declareUnknowns(unknowns);
    system.initSolution();
    GCS::VEC_I ids;
    system.getConflicting(ids);
    if (!ids.empty()) {
        if (ids.size() > 64) return -65;
        for (size_t i = 0; i < ids.size(); ++i) conflicts[i] = ids[i];
        return -static_cast<int>(ids.size());
    }
    if (system.dofsNumber() < 0 || system.solve() != GCS::Success) return -65;
    system.applySolution();
    for (int i = 0; i < count; ++i) if (!inRange(xy[i])) return -65;
    return system.dofsNumber();
}

#ifndef __EMSCRIPTEN__
int main() {
    unsigned char counts[2];
    while (std::fread(counts, 1, 1, stdin) == 1) {
        if (std::fread(counts + 1, 1, 1, stdin) != 1) return 1;
        const int count = counts[0], size = counts[1];
        if (count > 32 || size > 64) return 1;
        if (std::fread(xy, sizeof(double), count, stdin) != counts[0]) return 1;
        if (std::fread(rows, sizeof(rows[0]), size, stdin) != counts[1]) return 1;
        const int result = solve(count, size);
        if (result == -65) return 1;
        if (std::fwrite(&result, sizeof(result), 1, stdout) != 1) return 1;
        const size_t length = result < 0 ? -result : count;
        if (std::fwrite(result < 0 ? conflicts : xy, sizeof(double), length, stdout) != length) return 1;
    }
    return std::feof(stdin) ? 0 : 1;
}
#endif
