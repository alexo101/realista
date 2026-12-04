/** Existing reports remain in history; only reports after the review count are open. */
export function pendingFraudReports(total: number, reviewed: number): number {
  return Math.max(0, total - reviewed);
}
