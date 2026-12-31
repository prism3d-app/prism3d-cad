export { decodeMesh, type Mesh, type Point } from "./geometry.ts";
export { inspectMesh, type Defect } from "./inspect.ts";
export { admitInspection, inspectPackedMesh, inspectionLimits, type InspectionLimits, type PackedInspection } from "./packed.ts";
export { sectionMesh, type Plane, type Segment } from "./section.ts";
export { distanceToMesh, clearance, deviation } from "./distance.ts";
export { printability, type Finding, type Process } from "./printability.ts";
export { compareCorrection, type CorrectionPlan, type CorrectionResult } from "./correction.ts";
export {
  admitPackedQuery, queryPackedMesh, queryLimits,
  type MeshQuery, type PackedQueryResult, type PackedSurface, type QueryLimits,
} from "./query.ts";
