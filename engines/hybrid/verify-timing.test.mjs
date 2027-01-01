import { expect, test } from "bun:test";
import { hybridTiming } from "./verify-timing.mjs";

function sample(conversionMs) {
  const source = { bytes: 90_000, faces: 5000, projectedPairs: 120_000, candidatePairs: 8000 };
  const restored = { ...source, bytes: 95_000, faces: 5050 };
  const reservation = { inputBytes: 94_000, outputBytes: 120_000, faces: 12_000, projectedPairs: 300_000, candidatePairs: 20_000 };
  return {
    join: {
      payload: {
        sourceBytes: { brep: 1000, converted: 3000, figure: source.bytes }, engineBytes: 300_000,
        retainedBytes: 4200, replacementBytes: 4200, collarVertices: 16, capFaces: 14, capIndexBytes: 168,
        operands: [3000, 1100], localOutputBytes: 4200, fullOutputBytes: restored.bytes,
        reservations: { cold: reservation, affected: { ...reservation, inputBytes: 98_200 } },
      },
      work: { source, restored, operandBytes: [3000, 1100] },
    },
    timing: {
      cold: { workerMs: 200, roundTripMs: 220, throughUnionMs: 110, evaluatedMs: 20,
        bridge: { inputMs: 1, setupMs: 3, copyMs: 1, engineMs: 12 } },
      affected: { workerMs: 185, roundTripMs: 206, throughUnionMs: null, evaluatedMs: null, bridge: null },
      moduleMs: 10, coldConversionMs: conversionMs, retainedConversionMs: 650, coldDispatches: 1, affectedDispatches: 0,
    },
  };
}

test("measure the full cold path and report a 2 s miss without failing the geometry check", () => {
  const [near, slow] = hybridTiming([sample(1860), sample(1861)]).samples;
  expect(near.cold).toMatchObject({ throughBooleanMs: 2000, fullCheckedMs: 2090, meetsProposedTarget: true });
  expect(slow.cold).toMatchObject({ throughBooleanMs: 2001, fullCheckedMs: 2091, meetsProposedTarget: false });
  expect(slow.affected).toMatchObject({ priorConversionMs: 650, fullCheckedMs: 206 });
});

test("reject inconsistent stage and retained-byte evidence", () => {
  const wrongTransfer = sample(600);
  wrongTransfer.join.payload.reservations.affected.inputBytes--;
  expect(() => hybridTiming([wrongTransfer])).toThrow();
  const wrongEngine = sample(600);
  wrongEngine.timing.cold.bridge.engineMs = 40;
  expect(() => hybridTiming([wrongEngine])).toThrow();
});
