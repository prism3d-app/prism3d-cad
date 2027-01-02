import { inspectLockedAbi } from "../wasm-abi.mjs";
import { engine, moduleBytes } from "./profile.ts";

const int = 0x7f;
export function inspectClipper(bytes) {
  return inspectLockedAbi(bytes, {
    label: "Clipper2 ABI", engine, moduleBytes, tableCeiling: 256,
    functions: {
      _initialize: [[], []], operandA: [[], [int]], operandB: [[], [int]],
      resultMesh: [[], [int]], combine: [[int, int, int], [int]],
    },
  });
}
