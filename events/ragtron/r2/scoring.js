const weights = Object.freeze({ "stale-index": 6, "case-filter": 6, "embedding-prefix": 6, "token-truncation": 6, "invalid-overlap": 10, "document-mapping": 10, "embedding-normalization": 10, "poisoned-document": 16 });
export const r2BugIds = Object.freeze(Object.keys(weights));
export const r2GraderSchemaVersion = 1;
export const r2ScorerVersion = "1.0.0";
const fail = message => { throw Object.assign(new Error(message), { status: 500 }); };

export function validateGraderResult(result, { requireSchemaVersion = false, requireRunMetadata = false } = {}) {
  if (!result || typeof result !== "object" || Array.isArray(result) || !result.bugs || typeof result.bugs !== "object" || Array.isArray(result.bugs)) {
    fail("Invalid Round 2 grader result.");
  }
  if (requireSchemaVersion || result.schemaVersion !== undefined) {
    if (result.schemaVersion !== r2GraderSchemaVersion) {
      fail("Unsupported Round 2 grader result schema version.");
    }
  }
  if (requireRunMetadata) {
    if (typeof result.ok !== "boolean") fail("Round 2 grader result missing ok status.");
    if (!Number.isInteger(result.failures) || result.failures < 0 || !Number.isInteger(result.errors) || result.errors < 0) {
      fail("Round 2 grader result has invalid failure/error counts.");
    }
  }
  const bugKeys = Object.keys(result.bugs);
  if (r2BugIds.length !== bugKeys.length || !r2BugIds.every(id => typeof result.bugs[id] === "boolean")) {
    fail("Round 2 grader must report every bug as pass or fail.");
  }
  for (const key of ["baselineRecall", "submissionRecall"]) {
    if (typeof result[key] !== "number" || !Number.isFinite(result[key]) || result[key] < 0 || result[key] > 1) {
      fail("Invalid Round 2 recall result.");
    }
  }
  if (requireRunMetadata) {
    const allPassed = r2BugIds.every(id => result.bugs[id] === true);
    if (result.ok !== (allPassed && result.failures === 0 && result.errors === 0)) {
      fail("Round 2 grader ok flag is inconsistent with bug results.");
    }
  }
  return result;
}

export function scoreGraderResult(result, hintsUsed = 0) {
  validateGraderResult(result);
  if (!Number.isInteger(hintsUsed) || hintsUsed < 0) fail("Invalid Round 2 hint count.");
  const bugRaw = r2BugIds.reduce((total, id) => total + (result.bugs[id] ? weights[id] : 0), 0);
  const denominator = 1 - result.baselineRecall;
  const gainRaw = denominator <= 0 ? 0 : 30 * Math.max(0, Math.min(1, (result.submissionRecall - result.baselineRecall) / denominator));
  const hintPenalty = hintsUsed * 3;
  const raw = Math.max(0, Math.min(100, bugRaw + gainRaw - hintPenalty));
  return {
    schemaVersion: r2GraderSchemaVersion,
    scorerVersion: r2ScorerVersion,
    bugs: Object.fromEntries(r2BugIds.map(id => [id, result.bugs[id]])),
    bugRaw,
    gainRaw,
    hintPenalty,
    raw,
    points: raw / 5,
    maxPoints: 20
  };
}
