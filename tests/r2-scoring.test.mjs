import assert from "node:assert/strict";
import test from "node:test";
import { r2BugIds, r2GraderSchemaVersion, scoreGraderResult, validateGraderResult } from "../events/ragtron/r2/scoring.js";

const all = Object.fromEntries(r2BugIds.map(id => [id, true]));

test("Round 2 scorer maps per-bug results, improvement, and hint penalties", () => {
  const value = scoreGraderResult({ schemaVersion: r2GraderSchemaVersion, bugs: all, baselineRecall: 0.5, submissionRecall: 0.75 }, 2);
  assert.equal(value.schemaVersion, 1);
  assert.equal(value.scorerVersion, "1.0.0");
  assert.equal(value.bugRaw, 70);
  assert.equal(value.gainRaw, 15);
  assert.equal(value.hintPenalty, 6);
  assert.equal(value.raw, 79);
  assert.equal(value.points, 15.8);
});

test("Round 2 scorer clamps gain and rejects incomplete or invalid grader output", () => {
  assert.equal(scoreGraderResult({ bugs: all, baselineRecall: 1, submissionRecall: 1 }).gainRaw, 0);
  assert.throws(() => scoreGraderResult({ bugs: { ...all, "stale-index": "yes" }, baselineRecall: 0, submissionRecall: 0 }), { status: 500 });
  assert.throws(() => scoreGraderResult({ bugs: all, baselineRecall: -0.1, submissionRecall: 0 }), { status: 500 });
  assert.throws(() => scoreGraderResult({ schemaVersion: 99, bugs: all, baselineRecall: 0, submissionRecall: 1 }), { status: 500 });
  assert.throws(() => validateGraderResult({ ok: true, failures: 0, errors: 0 }, { requireSchemaVersion: true, requireRunMetadata: true }), { status: 500 });
  assert.throws(() => validateGraderResult({ schemaVersion: 1, ok: true, bugs: { ...all, "stale-index": false }, baselineRecall: 0, submissionRecall: 1, failures: 1, errors: 0 }, { requireSchemaVersion: true, requireRunMetadata: true }), { status: 500 });
  assert.throws(() => validateGraderResult({ schemaVersion: 1, ok: true, bugs: all, baselineRecall: 0, submissionRecall: 1, failures: -1, errors: 0 }, { requireSchemaVersion: true, requireRunMetadata: true }), { status: 500 });
});
