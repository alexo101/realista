import test from "node:test";
import assert from "node:assert/strict";
import { pendingFraudReports } from "./fraud-report-review";

test("dismissed reports are not counted as open, but later reports are", () => {
  assert.equal(pendingFraudReports(3, 0), 3);
  assert.equal(pendingFraudReports(3, 3), 0);
  assert.equal(pendingFraudReports(4, 3), 1);
  assert.equal(pendingFraudReports(1, 2), 0);
});
