#include "GCS.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

// Private bridge: at most 16 XY points and 64 scalar equations.
// Each row is (destination, source, offset), with -1 denoting a fixed datum.
namespace {
double xy[32], rows[64][3], conflicts[64];
constexpr int failure = -65;

bool inRange(double value) {
    return std::abs(value) <= 10000;
}

bool validCounts(int count, int size) {
    return count >= 2 && count <= 32 && count % 2 == 0 && size >= 1 && size <= 64;
}

bool validIndex(double index, int count) {
    return index >= 0 && index < count && index == std::floor(index);
}

bool add(GCS::System& system, int index, int count) {
    auto& [to, from, offset] = rows[index];
    if (!validIndex(to, count) || !inRange(offset)) return false;
    double* target = xy + static_cast<int>(to);
    const int tag = index + 1; // zero and negative tags are reserved
    if (from == -1) {
        system.addConstraintEqual(target, &offset, tag);
        return true;
    }
    if (!validIndex(from, count)) return false;
    const int source = static_cast<int>(from);
    if (from == to || source % 2 != static_cast<int>(to) % 2) return false;
    if (offset == 0) system.addConstraintEqual(xy + source, target, tag);
    else system.addConstraintDifference(xy + source, target, &offset, tag);
    return true;
}

int evaluate(GCS::System& system, int count) {
    system.initSolution();
    GCS::VEC_I ids;
    system.getConflicting(ids);
    if (!ids.empty()) {
        if (ids.size() > 64) return failure;
        std::copy(ids.begin(), ids.end(), conflicts);
        return -static_cast<int>(ids.size());
    }
    if (system.dofsNumber() < 0 || system.solve() != GCS::Success) return failure;
    system.applySolution();
    if (!std::all_of(xy, xy + count, inRange)) return failure;
    return system.dofsNumber();
}
}

extern "C" double* coordinates() { return xy; }
extern "C" double* equations() { return rows[0]; }
extern "C" double* tags() { return conflicts; }

// Nonnegative: remaining DOF. Negative: negated conflict count, or -65 on failure.
extern "C" int solve(int count, int size) {
    if (!validCounts(count, size) || !std::all_of(xy, xy + count, inRange)) return failure;
    GCS::VEC_pD unknowns;
    for (int i = 0; i < count; ++i) unknowns.push_back(xy + i);
    GCS::System system;
    for (int i = 0; i < size; ++i) if (!add(system, i, count)) return failure;
    system.declareUnknowns(unknowns);
    return evaluate(system, count);
}

#ifndef __EMSCRIPTEN__
static bool writeResult(int result, int count) {
    if (result == failure) return false;
    if (std::fwrite(&result, sizeof(result), 1, stdout) != 1) return false;
    const size_t length = result < 0 ? -result : count;
    return std::fwrite(result < 0 ? conflicts : xy, sizeof(double), length, stdout) == length;
}

int main() {
    int count;
    while ((count = std::fgetc(stdin)) != EOF) {
        const int size = std::fgetc(stdin);
        if (!validCounts(count, size)) return 1;
        if (std::fread(xy, sizeof(double), count, stdin) != static_cast<size_t>(count)) return 1;
        if (std::fread(rows, sizeof(rows[0]), size, stdin) != static_cast<size_t>(size)) return 1;
        if (!writeResult(solve(count, size), count)) return 1;
    }
    return std::ferror(stdin) ? 1 : 0;
}
#endif
