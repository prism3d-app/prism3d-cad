import assert from "node:assert/strict";

const targetMs = 2000;
const clockSlackMs = 2;
const limits = { operandBytes: 65_536, resultBytes: 262_144, workingBytes: 32 * 1024 ** 2 };

function nonnegative(...times) {
  assert.ok(times.every(t => Number.isFinite(t) && t >= 0), "missing or invalid timing stage");
}

function workerOverhead({ workerMs, roundTripMs }) {
  nonnegative(workerMs, roundTripMs);
  assert.ok(workerMs <= roundTripMs + clockSlackMs);
  return Math.max(0, roundTripMs - workerMs);
}

function measure({ cold, affected, coldConversionMs, retainedConversionMs, moduleMs, coldDispatches, affectedDispatches }) {
  assert.equal(coldDispatches, 1);
  assert.equal(affectedDispatches, 0);
  assert.equal(affected.throughUnionMs, null);
  assert.equal(affected.evaluatedMs, null);
  assert.equal(affected.bridge, null);
  const { throughUnionMs, evaluatedMs, workerMs, bridge } = cold;
  const { inputMs, setupMs, copyMs, engineMs } = bridge;
  nonnegative(coldConversionMs, retainedConversionMs, moduleMs, throughUnionMs, evaluatedMs, inputMs, setupMs, copyMs, engineMs);
  assert.ok(inputMs + setupMs + copyMs + engineMs <= evaluatedMs + clockSlackMs);
  assert.ok(evaluatedMs <= throughUnionMs && throughUnionMs <= workerMs);
  const coldOverheadMs = workerOverhead(cold), affectedOverheadMs = workerOverhead(affected);
  const throughBooleanMs = coldConversionMs + moduleMs + coldOverheadMs + throughUnionMs;
  const fullCheckedMs = coldConversionMs + moduleMs + cold.roundTripMs;
  assert.ok(throughBooleanMs <= fullCheckedMs + clockSlackMs);
  return {
    cold: { ...cold, conversionMs: coldConversionMs, moduleMs, overheadMs: coldOverheadMs, throughBooleanMs,
      fullCheckedMs, meetsProposedTarget: throughBooleanMs <= targetMs },
    affected: { ...affected, priorConversionMs: retainedConversionMs, overheadMs: affectedOverheadMs,
      fullCheckedMs: affected.roundTripMs },
  };
}

function checkAggregate({ inputBytes, outputBytes, faces, projectedPairs, candidatePairs }, fullOutputBytes, { source, restored }) {
  assert.ok(inputBytes <= 1_048_576 && outputBytes <= 1_048_576 && fullOutputBytes <= outputBytes);
  assert.ok(source.faces + restored.faces <= faces && faces <= 16_384);
  assert.ok(source.projectedPairs + restored.projectedPairs <= projectedPairs && projectedPairs <= 64_000_000);
  assert.ok(source.candidatePairs + restored.candidatePairs <= candidatePairs && candidatePairs <= 2_000_000);
}

function checkReservation({ payload, work }) {
  const { sourceBytes, engineBytes, retainedBytes, replacementBytes, operands, localOutputBytes, fullOutputBytes, reservations } = payload;
  const { cold, affected } = reservations;
  const input = sourceBytes.figure + sourceBytes.brep + sourceBytes.converted;
  assert.equal(cold.inputBytes, input);
  assert.equal(affected.inputBytes, input + retainedBytes);
  assert.ok(engineBytes > 0 && retainedBytes > 0 && replacementBytes === retainedBytes);
  assert.deepEqual(operands, work.operandBytes);
  assert.equal(operands.length, 2);
  assert.ok(operands.every(n => n > 0 && n <= limits.operandBytes));
  assert.ok(localOutputBytes > 0 && localOutputBytes <= limits.resultBytes);
  assert.equal(sourceBytes.figure, work.source.bytes);
  assert.equal(fullOutputBytes, work.restored.bytes);
  assert.equal(payload.capFaces, payload.collarVertices - 2);
  assert.equal(payload.capIndexBytes, 12 * payload.capFaces);
  for (const reservation of [cold, affected]) checkAggregate(reservation, fullOutputBytes, work);
}

export function hybridTiming(results) {
  const samples = results.map(({ join, timing }) => {
    checkReservation(join);
    return measure(timing);
  });
  const { payload, work } = results[0].join;
  return { proposedTargetMs: targetMs, bridgeLimits: limits, payload, inspection: work, samples };
}
