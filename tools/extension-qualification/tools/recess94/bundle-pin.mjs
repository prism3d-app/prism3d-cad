import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// This caller has the newer packed SDK and the #94 harness. It is not the
// caller approved for the standalone organizer profile.
const reviewed = "e0f70c52f7c2226995a9ef3907ac291301a6259c75aca3aec5b2afe91f8c76f8";

export function checkedCaller(path) {
  const caller = readFileSync(path);
  const adapter = createHash("sha256").update(caller).digest("hex");
  assert.equal(adapter, reviewed, "Unreviewed #94 organizer host bundle");
  return { caller, adapter };
}
