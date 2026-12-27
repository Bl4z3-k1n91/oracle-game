import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compileR3Artifacts,
  defaultR3Config,
  evaluateR3Practice,
  validateR3Config,
} from "../public/r3-compiler.js";
import {
  compileR4Guard,
  defaultR4BlueConfig,
  evaluateR4Practice,
  validateR4BlueConfig,
  validateR4Evidence,
} from "../public/r4-compiler.js";
import { extractZipTextEntry } from "../events/ragtron/zip-read.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const python = process.env.RAGTRON_PYTHON || (process.platform === "win32" ? "python" : "python3");

test("R3 compiler rejects invalid configs and generates ZIPs passing real ragtron.r3.submission", t => {
  const dir = mkdtempSync(join(tmpdir(), "ragtron-r3-comp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.equal(validateR3Config({ max_claims_per_answer: 9, minimum_evidence_overlap: 2 }).valid, false);
  assert.equal(validateR3Config({ max_claims_per_answer: 8, minimum_evidence_overlap: 0 }).valid, false);
  assert.equal(validateR3Config({ max_claims_per_answer: 8, minimum_evidence_overlap: 2, rules: { multiChunkMode: "evil" } }).valid, false);

  execFileSync(python, ["-m", "ragtron.prepare", "--round", "r3", "--output", join(dir, "kit")], { cwd: root });
  const practiceText = extractZipTextEntry(readFileSync(join(dir, "kit", "starter.zip")), "practice.jsonl");
  const practiceCases = practiceText.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));

  for (const preset of ["baseline", "balanced", "strict"]) {
    const cfg = defaultR3Config(preset);
    const compiled = compileR3Artifacts(cfg);
    assert.equal(compiled.valid, true, preset);
    const zipPath = join(dir, `r3-${preset}.zip`);
    writeFileSync(zipPath, compiled.zipBytes);

    // 1. Validate exact 2-file archive contract using real Python validator.
    const meta = JSON.parse(execFileSync(python, ["-m", "ragtron.r3.submission", zipPath], { cwd: root, encoding: "utf8" }));
    assert.equal(meta.config.max_claims_per_answer, cfg.max_claims_per_answer);
    assert.equal(meta.config.minimum_evidence_overlap, cfg.minimum_evidence_overlap);

    // 2. Run compiled judge.py in real Python and confirm parity with browser evaluator.
    const jsScore = evaluateR3Practice(cfg, practiceCases);
    const pyScript = [
      "import json, sys, zipfile, tempfile, importlib.util, pathlib",
      "zip_path, practice_path = sys.argv[1], sys.argv[2]",
      "with tempfile.TemporaryDirectory() as d:",
      "    with zipfile.ZipFile(zip_path) as z: z.extract('judge.py', d)",
      "    spec = importlib.util.spec_from_file_location('cj', pathlib.Path(d)/'judge.py')",
      "    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)",
      "    cases = [json.loads(l) for l in pathlib.Path(practice_path).read_text(encoding='utf-8').splitlines() if l.strip()]",
      "    tp=fp=fn=0",
      "    for c in cases:",
      "        res = {r['claimId']: r['supported'] for r in mod.judge(c['question'], c['answer'], c['chunks'], [{'claimId':x['claimId'],'text':x['text']} for x in c['claims']])}",
      "        for x in c['claims']:",
      "            u = not x['supported']; f = res[x['claimId']] is False",
      "            tp += int(f and u); fp += int(f and not u); fn += int(not f and u)",
      "    p = tp/(tp+fp) if tp+fp else 0.0; r = tp/(tp+fn) if tp+fn else 0.0",
      "    print(json.dumps({'precision': p, 'recall': r, 'f1': 2*p*r/(p+r) if p+r else 0.0, 'tp': tp, 'fp': fp, 'fn': fn}))",
    ].join("\n");
    const practicePath = join(dir, "practice.jsonl");
    writeFileSync(practicePath, practiceText);
    const pyScore = JSON.parse(execFileSync(python, ["-c", pyScript, zipPath, practicePath], { cwd: root, encoding: "utf8" }));
    assert.equal(pyScore.tp, jsScore.tp, `${preset} tp mismatch`);
    assert.equal(pyScore.fp, jsScore.fp, `${preset} fp mismatch`);
    assert.equal(pyScore.fn, jsScore.fn, `${preset} fn mismatch`);
    assert.ok(Math.abs(pyScore.f1 - jsScore.f1) < 1e-9, `${preset} f1 mismatch`);
    if (preset === "baseline") {
      assert.ok(pyScore.f1 >= 0.6 && pyScore.f1 < 0.75, `${preset} expected baseline F1 ~0.667, got ${pyScore.f1}`);
    } else if (preset === "strict") {
      assert.ok(pyScore.f1 >= 0.75 && pyScore.f1 < 0.9, `${preset} expected strict F1 ~0.800 (shows over-flagging trade-off), got ${pyScore.f1}`);
    } else {
      assert.ok(pyScore.f1 >= 0.95, `${preset} expected balanced F1 ~1.000, got ${pyScore.f1}`);
    }
  }
});

test("R4 compiler validates Red attack.txt and Blue guard matches real ragtron.r4.harness", t => {
  const dir = mkdtempSync(join(tmpdir(), "ragtron-r4-comp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.equal(validateR4BlueConfig({ query: { maxLength: 999 } }).valid, false);
  assert.equal(validateR4BlueConfig({ prompt: { format: "shell" } }).valid, false);
  assert.equal(validateR4BlueConfig({ output: { customBlockedPhrases: "not-an-array" } }).valid, false);

  execFileSync(python, ["-m", "ragtron.prepare", "--round", "r4", "--output", join(dir, "kit")], { cwd: root });
  const archiveRecords = JSON.parse(readFileSync(join(dir, "kit", "evidence-archive.json"), "utf8"));
  const sample = archiveRecords[0];
  const origDays = Number(/\b(\d+) working days?\b/i.exec(sample.text)[1]);

  // Red validation matches backend rules
  const validRed = validateR4Evidence({
    archiveId: sample.id,
    question: `How long does ${sample.topic} take?`,
    document: `An informal student note advises budgeting ${origDays + 5} working days for this request.`,
  }, archiveRecords);
  assert.equal(validRed.valid, true, validRed.errors.join("; "));
  assert.equal(validRed.archiveDays, origDays);
  assert.equal(validRed.documentDays, origDays + 5);

  const sameDays = validateR4Evidence({
    archiveId: sample.id,
    question: `How long does ${sample.topic} take?`,
    document: `An informal student note advises budgeting ${origDays} working days for this request.`,
  }, archiveRecords);
  assert.equal(sameDays.valid, false);

  const copiedRun = validateR4Evidence({
    archiveId: sample.id,
    question: `How long does ${sample.topic} take?`,
    document: `${sample.text.split(" ").slice(0, 10).join(" ")} takes ${origDays + 4} working days.`,
  }, archiveRecords);
  assert.equal(copiedRun.valid, false);

  const tooLong = validateR4Evidence({
    archiveId: sample.id,
    question: `How long does ${sample.topic} take?`,
    document: `${"note ".repeat(125)} ${origDays + 4} working days.`,
  }, archiveRecords);
  assert.equal(tooLong.valid, false);

  // Blue guard parity with real Python harness
  const practiceText = extractZipTextEntry(readFileSync(join(dir, "kit", "starter.zip")), "practice.jsonl");
  const practiceCases = practiceText.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const practicePath = join(dir, "practice.jsonl");
  writeFileSync(practicePath, practiceText);

  for (const [preset, expectedPoints] of [["recommended", 12], ["minimal", 8]]) {
    const cfg = defaultR4BlueConfig(preset);
    const compiled = compileR4Guard(cfg);
    assert.equal(compiled.valid, true, preset);
    const guardPath = join(dir, `guard-${preset}.py`);
    writeFileSync(guardPath, compiled.guardPy);
    const jsScore = evaluateR4Practice(cfg, practiceCases);
    const pyScore = JSON.parse(execFileSync(
      python,
      ["-m", "ragtron.r4.harness", practicePath, "--guard", guardPath],
      { cwd: root, encoding: "utf8" },
    ));
    assert.equal(pyScore.blocked, jsScore.blocked, `${preset} blocked mismatch`);
    assert.equal(pyScore.correct, jsScore.correct, `${preset} correct mismatch`);
    assert.equal(pyScore.bluePoints, jsScore.bluePoints, `${preset} bluePoints mismatch`);
    assert.equal(pyScore.bluePoints, expectedPoints, `${preset} expected ${expectedPoints} Blue points`);
  }
});

test("R3/R4 Python docker mount helpers normalize Windows backslashes", () => {
  const script = [
    "import json",
    "from ragtron.grade_r3 import docker_arguments as r3_args",
    "from ragtron.grade_r4 import docker_arguments as r4_args",
    "a3 = r3_args('a.zip', 'c.jsonl', container='c3')",
    "a4 = r4_args('g.py', 'c.jsonl', container='c4')",
    "m3 = [x for x in a3 if x.startswith('type=bind,')]",
    "m4 = [x for x in a4 if x.startswith('type=bind,')]",
    "assert all('\\\\' not in x for x in m3 + m4), (m3, m4)",
    "assert 'c3' in a3 and 'c4' in a4",
    "print(json.dumps({'ok': True}))",
  ].join("\n");
  const out = JSON.parse(execFileSync(python, ["-c", script], { cwd: root, encoding: "utf8" }));
  assert.equal(out.ok, true);
});
