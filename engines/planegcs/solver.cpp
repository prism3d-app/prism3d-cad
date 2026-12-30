#include "GCS.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

// Private bridge: 16 XY points, 8 radii, 64 constraints. Indices are coordinate
// offsets. Line endpoints always start at an even offset.
namespace {
enum Kind { Scalar, Length, Direction, Parallel, Perpendicular, Equal, Angle, Gap,
            Target, Radius, RoundOnLine, External, LineOnRound, ArcEndpoint };
struct Rule { double kind, a, b, c, d, value, s, t; };
static_assert(sizeof(Rule) == 8 * sizeof(double));
double xy[40], conflicts[64];
Rule rows[64];
struct Contact { double x, y, angle; };
Contact contacts[64];
constexpr int failure = -65;

bool inRange(double value) {
    return std::abs(value) <= 10000;
}

bool validCounts(int count, int radii, int size) {
    return count >= 2 && count <= 32 && count % 2 == 0 && radii >= 0 && radii <= 8 && size >= 1 && size <= 64;
}

bool validIndex(double index, int count) {
    return index >= 0 && index < count && index == std::floor(index);
}

bool scalar(GCS::System& system, Rule& rule, int tag, int count) {
    const double to = rule.a, from = rule.b;
    double& offset = rule.value;
    if (!validIndex(to, count) || !inRange(offset)) return false;
    double* target = xy + static_cast<int>(to);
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

bool line(GCS::Line& result, double a, double b, int count) {
    if (!validIndex(a, count) || !validIndex(b, count)) return false;
    const int i = static_cast<int>(a), j = static_cast<int>(b);
    if (i % 2 || j % 2 || i == j) return false;
    result.p1 = GCS::Point(xy + i, xy + i + 1);
    result.p2 = GCS::Point(xy + j, xy + j + 1);
    return std::hypot(xy[i] - xy[j], xy[i+1] - xy[j+1]) > 1e-6;
}

bool pair(GCS::System& system, GCS::VEC_pD& unknowns, GCS::Line& first,
          GCS::Line& second, Rule& rule, int tag) {
    switch (static_cast<int>(rule.kind)) {
    case Parallel: system.addConstraintParallel(first, second, tag); break;
    case Perpendicular: system.addConstraintPerpendicular(first, second, tag); break;
    case Equal:
        // Two distances, one shared unknown. Never fix the authored length.
        unknowns.push_back(&rule.value);
        system.addConstraintEqualLength(first, second, &rule.value, tag);
        break;
    case Angle: system.addConstraintL2LAngle(first, second, &rule.value, tag); break;
    case Gap:
        system.addConstraintParallel(first, second, tag);
        system.addConstraintP2LDistance(second.p1, first, &rule.value, tag);
        break;
    default: return false;
    }
    return true;
}

bool lines(GCS::System& system, GCS::VEC_pD& unknowns, Rule& rule, int tag, int count) {
    GCS::Line first, second;
    if (!line(first, rule.a, rule.b, count)) return false;
    if (rule.kind == Length) system.addConstraintP2PDistance(first.p1, first.p2, &rule.value, tag);
    else if (rule.kind == Direction) system.addConstraintP2PAngle(first.p1, first.p2, &rule.value, tag);
    else {
        if (!line(second, rule.c, rule.d, count)) return false;
        return pair(system, unknowns, first, second, rule, tag);
    }
    return true;
}

// The built-in point-to-line distance is unsigned. Construct a radius
// from a movable contact on the line to the center at the requested turn.
bool tangent(GCS::System& system, GCS::VEC_pD& unknowns, GCS::Line& axis,
             GCS::Point& center, double* radius, double side, int tag) {
    const double dx = *axis.p2.x - *axis.p1.x, dy = *axis.p2.y - *axis.p1.y;
    const double length = std::hypot(dx, dy);
    if (!(length > 1e-6) || std::abs(side) != 1) return false;
    Contact& contact = contacts[tag - 1];
    contact.x = *center.x + side * *radius * dy / length;
    contact.y = *center.y - side * *radius * dx / length;
    contact.angle = side * std::acos(0.0);
    GCS::Point foot(&contact.x, &contact.y);
    unknowns.insert(unknowns.end(), {foot.x, foot.y});
    system.addConstraintPointOnLine(foot, axis, tag);
    system.addConstraintP2PDistance(foot, center, radius, tag);
    system.addConstraintL2LAngle(axis.p1, axis.p2, foot, center, &contact.angle, tag);
    return true;
}

bool roundRule(GCS::System& system, GCS::VEC_pD& unknowns, Rule& rule, int tag,
               GCS::Point& point, double* radius) {
    GCS::Point fixed(&rule.c, &rule.d);
    switch (static_cast<int>(rule.kind)) {
    case Radius:
        system.addConstraintEqual(radius, &rule.value, tag);
        break;
    case External:
        system.addConstraintTangentCircumf(point, fixed, radius, &rule.value, false, tag);
        break;
    case RoundOnLine: {
        GCS::Line axis;
        axis.p1 = fixed;
        axis.p2 = GCS::Point(&rule.s, &rule.t);
        return tangent(system, unknowns, axis, point, radius, rule.value, tag);
    }
    default: return false;
    }
    return true;
}

// Guide coordinates live in the invocation's rule buffer, never in the
// unknown vector. Solver tags therefore remain one-to-one with caller rules.
bool guided(GCS::System& system, GCS::VEC_pD& unknowns, Rule& rule, int tag, int count, int radii) {
    GCS::Point fixed(&rule.c, &rule.d);
    if (rule.kind == LineOnRound) {
        GCS::Line moving;
        if (!line(moving, rule.a, rule.b, count)) return false;
        return tangent(system, unknowns, moving, fixed, &rule.value, rule.s, tag);
    }
    if (!validIndex(rule.a, count) || static_cast<int>(rule.a) % 2) return false;
    double* x = xy + static_cast<int>(rule.a);
    GCS::Point point(x, x + 1);
    if (rule.kind == Target) {
        system.addConstraintP2PCoincident(point, fixed, tag);
        return true;
    }
    if (!validIndex(rule.b - count, radii)) return false;
    return roundRule(system, unknowns, rule, tag, point, xy + static_cast<int>(rule.b));
}

bool endpoint(GCS::System& system, Rule& rule, int tag, int count, int radii) {
    GCS::Line spoke;
    if (!line(spoke, rule.a, rule.c, count) || !validIndex(rule.b - count, radii)) return false;
    double* radius = xy + static_cast<int>(rule.b);
    system.addConstraintP2PDistance(spoke.p1, spoke.p2, radius, tag);
    system.addConstraintP2PAngle(spoke.p1, spoke.p2, &rule.value, tag);
    return true;
}

bool add(GCS::System& system, GCS::VEC_pD& unknowns, int index, int count, int radii) {
    Rule& rule = rows[index];
    const int tag = index + 1;
    if (!validIndex(rule.kind, ArcEndpoint + 1) || !std::isfinite(rule.value)) return false;
    if (rule.kind == ArcEndpoint) return endpoint(system, rule, tag, count, radii);
    if (rule.kind == Scalar) return scalar(system, rule, tag, count);
    if (rule.kind >= Target) return guided(system, unknowns, rule, tag, count, radii);
    return lines(system, unknowns, rule, tag, count);
}

bool axisConflict(const Rule& bearing, const Rule& other) {
    if (other.value != 0 || other.b < 0) return false;
    const int axis = static_cast<int>(other.a) % 2;
    const double a = other.a - axis, b = other.b - axis;
    if (std::min(a, b) != std::min(bearing.a, bearing.b)) return false;
    if (std::max(a, b) != std::max(bearing.a, bearing.b)) return false;
    // An explicitly accepted axis and a named bearing cannot both own the
    // same direction, even if they agree now. A zero span is not an axis.
    if (other.c == 1) return true;
    return std::abs(axis ? std::sin(bearing.value) : std::cos(bearing.value)) > 1e-9;
}

// PlaneGCS can return no tags for two competing directions, or only the
// axis tag when a driving direction is incompatible with that axis.
bool incompatible(const Rule& bearing, const Rule& other) {
    if (other.kind == Scalar) return axisConflict(bearing, other);
    if (other.kind != Direction || bearing.a != other.a || bearing.b != other.b) return false;
    return std::abs(std::remainder(bearing.value - other.value, 2 * std::acos(-1.0))) > 1e-9;
}

bool conflictingDirections(int size) {
    for (int i = 0; i < size; ++i) {
        if (rows[i].kind != Direction) continue;
        for (int j = 0; j < size; ++j) {
            if (!incompatible(rows[i], rows[j])) continue;
            conflicts[0] = std::min(i, j) + 1;
            conflicts[1] = std::max(i, j) + 1;
            return true;
        }
    }
    return false;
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
extern "C" Rule* constraints() { return rows; }
extern "C" double* tags() { return conflicts; }

// Nonnegative: remaining DOF. Negative: negated conflict count, or -65 on failure.
extern "C" int solveSketch(int count, int radii, int size) {
    if (!validCounts(count, radii, size) || !std::all_of(xy, xy + count + radii, inRange)) return failure;
    GCS::VEC_pD unknowns;
    for (int i = 0; i < count + radii; ++i) unknowns.push_back(xy + i);
    GCS::System system;
    for (int i = 0; i < size; ++i) if (!add(system, unknowns, i, count, radii)) return failure;
    if (conflictingDirections(size)) return -2;
    system.declareUnknowns(unknowns);
    return evaluate(system, count + radii);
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
        const int radii = std::fgetc(stdin), size = std::fgetc(stdin);
        if (!validCounts(count, radii, size)) return 1;
        const size_t values = count + radii;
        if (std::fread(xy, sizeof(double), values, stdin) != values) return 1;
        if (std::fread(rows, sizeof(rows[0]), size, stdin) != static_cast<size_t>(size)) return 1;
        if (!writeResult(solveSketch(count, radii, size), values)) return 1;
    }
    return std::ferror(stdin) ? 1 : 0;
}
#endif
