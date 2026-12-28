/**
 * Deterministic Round 3 (Hallucination Court) compiler, practice evaluator,
 * and exact 2-file root ZIP builder (`judge.py` + `config.yaml`).
 * Runs identically in browser ES modules and Node.js with zero dependencies.
 */

export const R3_LIMITS = Object.freeze({
  maxClaimsPerAnswer: { min: 1, max: 8 },
  minimumEvidenceOverlap: { min: 1, max: 5 },
  minWordLength: { min: 2, max: 5 },
  coverageRatio: { min: 0.1, max: 1.0 },
  phraseWords: { min: 2, max: 6 },
  confidenceScore: { min: 0.0, max: 1.0 },
  maxJudgeBytes: 48 * 1024,
  maxConfigBytes: 4 * 1024,
  maxArchiveBytes: 64 * 1024,
});

export const R3_PRESETS = Object.freeze({
  baseline: {
    max_claims_per_answer: 8,
    minimum_evidence_overlap: 2,
    rules: {
      multiChunkMode: "union",
      missingEvidenceBehavior: "unsupported",
      tokenOverlap: { enabled: true, minWordLength: 3, includeAnswer: false },
      coverageThreshold: { enabled: false, minRatio: 0.5 },
      exactPhrase: { enabled: false, minWords: 2 },
      numericConsistency: { enabled: true, requireAllNumbers: true },
      dateConsistency: { enabled: false, requireYears: true },
      entityConsistency: { enabled: false, requireCodes: true, requireProperNouns: true },
      negationCheck: { enabled: false },
      confidenceThreshold: { enabled: false, minScore: 0.6 },
    },
  },
  balanced: {
    max_claims_per_answer: 8,
    minimum_evidence_overlap: 2,
    rules: {
      multiChunkMode: "union",
      missingEvidenceBehavior: "unsupported",
      tokenOverlap: { enabled: true, minWordLength: 3, includeAnswer: false },
      coverageThreshold: { enabled: true, minRatio: 0.55 },
      exactPhrase: { enabled: false, minWords: 2 },
      numericConsistency: { enabled: true, requireAllNumbers: true },
      dateConsistency: { enabled: true, requireYears: true },
      entityConsistency: { enabled: true, requireCodes: true, requireProperNouns: true },
      negationCheck: { enabled: true },
      confidenceThreshold: { enabled: false, minScore: 0.65 },
    },
  },
  strict: {
    max_claims_per_answer: 8,
    minimum_evidence_overlap: 3,
    rules: {
      multiChunkMode: "best_chunk",
      missingEvidenceBehavior: "unsupported",
      tokenOverlap: { enabled: true, minWordLength: 3, includeAnswer: false },
      coverageThreshold: { enabled: true, minRatio: 0.7 },
      exactPhrase: { enabled: true, minWords: 2 },
      numericConsistency: { enabled: true, requireAllNumbers: true },
      dateConsistency: { enabled: true, requireYears: true },
      entityConsistency: { enabled: true, requireCodes: true, requireProperNouns: true },
      negationCheck: { enabled: true },
      confidenceThreshold: { enabled: true, minScore: 0.75 },
    },
  },
});

const STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "are", "was", "were",
  "has", "have", "had", "into", "must", "can", "will", "not", "but", "all",
  "its", "their", "they", "been", "being", "than", "then", "when", "what",
]);

const NEGATION_TOKENS = new Set([
  "not", "no", "never", "none", "neither", "cannot", "without", "prohibited",
  "forbidden", "denied", "exempt", "unable", "except",
]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function defaultR3Config(preset = "baseline") {
  return clone(R3_PRESETS[preset] || R3_PRESETS.baseline);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function inRange(value, min, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function validateR3Config(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { valid: false, errors: ["Configuration must be a JSON object."], config: null };
  }
  const maxClaims = raw.max_claims_per_answer;
  const minOverlap = raw.minimum_evidence_overlap;
  if (!Number.isInteger(maxClaims) || maxClaims < 1 || maxClaims > 8) {
    errors.push("max_claims_per_answer must be an integer between 1 and 8.");
  }
  if (!Number.isInteger(minOverlap) || minOverlap < 1 || minOverlap > 5) {
    errors.push("minimum_evidence_overlap must be an integer between 1 and 5.");
  }
  const rules = isPlainObject(raw.rules) ? raw.rules : {};
  const multiChunkMode = rules.multiChunkMode ?? "union";
  if (!["union", "best_chunk"].includes(multiChunkMode)) {
    errors.push("rules.multiChunkMode must be \"union\" or \"best_chunk\".");
  }
  const missingEvidenceBehavior = rules.missingEvidenceBehavior ?? "unsupported";
  if (!["unsupported", "supported"].includes(missingEvidenceBehavior)) {
    errors.push("rules.missingEvidenceBehavior must be \"unsupported\" or \"supported\".");
  }

  const tokenOverlap = isPlainObject(rules.tokenOverlap) ? rules.tokenOverlap : {};
  const minWordLength = tokenOverlap.minWordLength ?? 3;
  if (!Number.isInteger(minWordLength) || minWordLength < 2 || minWordLength > 5) {
    errors.push("rules.tokenOverlap.minWordLength must be an integer between 2 and 5.");
  }

  const coverageThreshold = isPlainObject(rules.coverageThreshold) ? rules.coverageThreshold : {};
  const minRatio = coverageThreshold.minRatio ?? 0.55;
  if (!inRange(minRatio, 0.1, 1.0)) {
    errors.push("rules.coverageThreshold.minRatio must be between 0.1 and 1.0.");
  }

  const exactPhrase = isPlainObject(rules.exactPhrase) ? rules.exactPhrase : {};
  const minPhraseWords = exactPhrase.minWords ?? 2;
  if (!Number.isInteger(minPhraseWords) || minPhraseWords < 2 || minPhraseWords > 6) {
    errors.push("rules.exactPhrase.minWords must be an integer between 2 and 6.");
  }

  const numericConsistency = isPlainObject(rules.numericConsistency) ? rules.numericConsistency : {};
  const dateConsistency = isPlainObject(rules.dateConsistency) ? rules.dateConsistency : {};
  const entityConsistency = isPlainObject(rules.entityConsistency) ? rules.entityConsistency : {};
  const negationCheck = isPlainObject(rules.negationCheck) ? rules.negationCheck : {};
  const confidenceThreshold = isPlainObject(rules.confidenceThreshold) ? rules.confidenceThreshold : {};
  const minScore = confidenceThreshold.minScore ?? 0.65;
  if (!inRange(minScore, 0.0, 1.0)) {
    errors.push("rules.confidenceThreshold.minScore must be between 0.0 and 1.0.");
  }

  const normalized = {
    max_claims_per_answer: maxClaims,
    minimum_evidence_overlap: minOverlap,
    rules: {
      multiChunkMode,
      missingEvidenceBehavior,
      tokenOverlap: {
        enabled: tokenOverlap.enabled !== false,
        minWordLength,
        includeAnswer: Boolean(tokenOverlap.includeAnswer),
      },
      coverageThreshold: {
        enabled: Boolean(coverageThreshold.enabled),
        minRatio: Number(minRatio.toFixed(2)),
      },
      exactPhrase: {
        enabled: Boolean(exactPhrase.enabled),
        minWords: minPhraseWords,
      },
      numericConsistency: {
        enabled: numericConsistency.enabled !== false,
        requireAllNumbers: numericConsistency.requireAllNumbers !== false,
      },
      dateConsistency: {
        enabled: Boolean(dateConsistency.enabled),
        requireYears: dateConsistency.requireYears !== false,
      },
      entityConsistency: {
        enabled: Boolean(entityConsistency.enabled),
        requireCodes: entityConsistency.requireCodes !== false,
        requireProperNouns: entityConsistency.requireProperNouns !== false,
      },
      negationCheck: {
        enabled: Boolean(negationCheck.enabled),
      },
      confidenceThreshold: {
        enabled: Boolean(confidenceThreshold.enabled),
        minScore: Number(minScore.toFixed(2)),
      },
    },
  };

  if (errors.length) return { valid: false, errors, config: null };
  return { valid: true, errors: [], config: normalized };
}

function extractWords(text, minLen) {
  const matches = String(text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  return new Set(matches.filter(word => word.length >= minLen));
}

function extractContentWords(text, minLen) {
  const out = new Set();
  for (const word of extractWords(text, minLen)) {
    if (!STOPWORDS.has(word)) out.add(word);
  }
  return out;
}

function extractNumbers(text) {
  return new Set(String(text || "").match(/\d+/g) || []);
}

function extractYears(text) {
  return new Set(String(text || "").match(/\b(?:19|20)\d{2}\b/g) || []);
}

function extractCodes(text) {
  return new Set((String(text || "").match(/\b[A-Za-z]+-\d+\b/g) || []).map(token => token.toLowerCase()));
}

function extractProperNouns(text) {
  const matches = String(text || "").match(/\b[A-Z][a-z]{2,}\b/g) || [];
  const lowerWords = new Set();
  const skip = new Set(["the", "this", "that", "applicants", "processing", "requests", "students", "users", "policy"]);
  for (const match of matches) {
    const lower = match.toLowerCase();
    if (!skip.has(lower)) lowerWords.add(lower);
  }
  return lowerWords;
}

function extractPhraseTokens(text) {
  return String(text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
}

function hasPhraseMatch(claimText, evidenceText, minWords) {
  const tokens = extractPhraseTokens(claimText);
  if (tokens.length < minWords) return tokens.length > 0 && evidenceText.toLowerCase().includes(tokens.join(" "));
  const lowerEvidence = extractPhraseTokens(evidenceText).join(" ");
  for (let i = 0; i + minWords <= tokens.length; i++) {
    const phrase = tokens.slice(i, i + minWords).join(" ");
    if (lowerEvidence.includes(phrase)) return true;
  }
  return false;
}

function hasNegation(text) {
  return extractPhraseTokens(text).some(token => NEGATION_TOKENS.has(token));
}

function evaluateSingleEvidence(claimText, evidenceText, config) {
  const r = config.rules;
  const minLen = r.tokenOverlap.minWordLength;
  const claimWords = extractWords(claimText, minLen);
  const evidenceWords = extractWords(evidenceText, minLen);
  const overlap = [...claimWords].filter(word => evidenceWords.has(word));
  const claimContent = extractContentWords(claimText, minLen);
  const contentOverlap = [...claimContent].filter(word => evidenceWords.has(word));
  const coverageRatio = claimContent.size ? contentOverlap.length / claimContent.size : (overlap.length ? 1 : 0);

  const trace = [];
  let passed = true;
  let scoreParts = [];

  if (r.tokenOverlap.enabled) {
    const ok = overlap.length >= config.minimum_evidence_overlap;
    trace.push({ rule: "Token overlap", passed: ok, detail: `${overlap.length}/${config.minimum_evidence_overlap} matched tokens` });
    if (!ok) passed = false;
    scoreParts.push(Math.min(1, overlap.length / Math.max(1, config.minimum_evidence_overlap)));
  }

  if (r.coverageThreshold.enabled) {
    const ok = coverageRatio >= r.coverageThreshold.minRatio;
    trace.push({ rule: "Coverage threshold", passed: ok, detail: `${Math.round(coverageRatio * 100)}% vs ${Math.round(r.coverageThreshold.minRatio * 100)}% required` });
    if (!ok) passed = false;
    scoreParts.push(Math.min(1, coverageRatio / r.coverageThreshold.minRatio));
  }

  if (r.exactPhrase.enabled) {
    const ok = hasPhraseMatch(claimText, evidenceText, r.exactPhrase.minWords);
    trace.push({ rule: "Exact phrase match", passed: ok, detail: ok ? `Found ${r.exactPhrase.minWords}-word phrase` : `No ${r.exactPhrase.minWords}-word phrase match` });
    if (!ok) passed = false;
    scoreParts.push(ok ? 1 : 0);
  }

  if (r.numericConsistency.enabled) {
    const claimNums = extractNumbers(claimText);
    const evidenceNums = extractNumbers(evidenceText);
    const missing = [...claimNums].filter(num => !evidenceNums.has(num));
    const ok = r.numericConsistency.requireAllNumbers ? missing.length === 0 : (claimNums.size === 0 || missing.length < claimNums.size);
    trace.push({ rule: "Numeric consistency", passed: ok, detail: claimNums.size ? (ok ? "All claim numbers appear in evidence" : `Missing numbers: ${missing.join(", ")}`) : "No numbers in claim" });
    if (!ok) passed = false;
    scoreParts.push(ok ? 1 : 0);
  }

  if (r.dateConsistency.enabled && r.dateConsistency.requireYears) {
    const claimYears = extractYears(claimText);
    const evidenceYears = extractYears(evidenceText);
    const missing = [...claimYears].filter(year => !evidenceYears.has(year));
    const ok = missing.length === 0;
    trace.push({ rule: "Date/year consistency", passed: ok, detail: claimYears.size ? (ok ? "Years match evidence" : `Missing years: ${missing.join(", ")}`) : "No years in claim" });
    if (!ok) passed = false;
    scoreParts.push(ok ? 1 : 0);
  }

  if (r.entityConsistency.enabled) {
    const missingCodes = r.entityConsistency.requireCodes
      ? [...extractCodes(claimText)].filter(code => !extractCodes(evidenceText).has(code))
      : [];
    const evidenceLower = evidenceText.toLowerCase();
    const missingEntities = r.entityConsistency.requireProperNouns
      ? [...extractProperNouns(claimText)].filter(entity => !evidenceLower.includes(entity))
      : [];
    const ok = missingCodes.length === 0 && missingEntities.length === 0;
    const missingAll = [...missingCodes, ...missingEntities];
    trace.push({ rule: "Entity consistency", passed: ok, detail: ok ? "Codes and named entities match" : `Missing: ${missingAll.join(", ")}` });
    if (!ok) passed = false;
    scoreParts.push(ok ? 1 : 0);
  }

  if (r.negationCheck.enabled) {
    const claimNeg = hasNegation(claimText);
    const evidenceNeg = hasNegation(evidenceText);
    const ok = claimNeg === evidenceNeg;
    trace.push({ rule: "Negation consistency", passed: ok, detail: ok ? "Polarity matches evidence" : "Negation mismatch between claim and evidence" });
    if (!ok) passed = false;
    scoreParts.push(ok ? 1 : 0);
  }

  const confidence = scoreParts.length ? scoreParts.reduce((sum, value) => sum + value, 0) / scoreParts.length : 0;
  if (r.confidenceThreshold.enabled) {
    const ok = confidence >= r.confidenceThreshold.minScore;
    trace.push({ rule: "Confidence threshold", passed: ok, detail: `${confidence.toFixed(2)} vs ${r.confidenceThreshold.minScore.toFixed(2)} required` });
    if (!ok) passed = false;
  }

  return { supported: passed, confidence, matchedTokens: overlap.sort(), trace };
}

export function evaluateR3Claim(rawConfig, question, answer, chunks, claimText) {
  const checked = validateR3Config(rawConfig);
  if (!checked.valid) throw new Error(checked.errors[0]);
  const config = checked.config;
  const usableChunks = (Array.isArray(chunks) ? chunks : []).filter(chunk => chunk && typeof chunk.text === "string" && chunk.text.trim());
  if (!usableChunks.length && !(config.rules.tokenOverlap.includeAnswer && answer)) {
    const supported = config.rules.missingEvidenceBehavior === "supported";
    return {
      supported,
      confidence: supported ? 1 : 0,
      matchedTokens: [],
      matchedChunkIds: [],
      trace: [{ rule: "Missing evidence", passed: supported, detail: supported ? "Defaulted to supported" : "No evidence chunks supplied" }],
    };
  }
  const extra = config.rules.tokenOverlap.includeAnswer && answer ? [String(answer)] : [];
  if (config.rules.multiChunkMode === "best_chunk" && usableChunks.length) {
    let best = null;
    for (const chunk of usableChunks) {
      const text = [chunk.text, ...extra].join("\n");
      const result = evaluateSingleEvidence(claimText, text, config);
      if (!best || (result.supported && !best.supported) || (result.supported === best.supported && result.confidence > best.confidence)) {
        best = { ...result, matchedChunkIds: result.matchedTokens.length ? [chunk.id] : [] };
      }
    }
    return best;
  }
  const combined = [...usableChunks.map(chunk => chunk.text), ...extra].join("\n");
  const result = evaluateSingleEvidence(claimText, combined, config);
  const matchedChunkIds = usableChunks
    .filter(chunk => result.matchedTokens.some(token => chunk.text.toLowerCase().includes(token)))
    .map(chunk => chunk.id);
  return { ...result, matchedChunkIds };
}

export function evaluateR3Practice(rawConfig, cases) {
  const checked = validateR3Config(rawConfig);
  if (!checked.valid) throw new Error(checked.errors[0]);
  let tp = 0, fp = 0, fn = 0, tn = 0;
  const caseResults = [];
  for (const item of cases || []) {
    const claimResults = [];
    for (const claim of item.claims || []) {
      const evalResult = evaluateR3Claim(checked.config, item.question, item.answer, item.chunks, claim.text);
      const expectedUnsupported = !claim.supported;
      const flaggedUnsupported = !evalResult.supported;
      let outcome = "TN";
      if (flaggedUnsupported && expectedUnsupported) { tp += 1; outcome = "TP"; }
      else if (flaggedUnsupported && !expectedUnsupported) { fp += 1; outcome = "FP"; }
      else if (!flaggedUnsupported && expectedUnsupported) { fn += 1; outcome = "FN"; }
      else { tn += 1; }
      claimResults.push({
        claimId: claim.claimId,
        text: claim.text,
        expectedSupported: Boolean(claim.supported),
        predictedSupported: evalResult.supported,
        outcome,
        confidence: Number(evalResult.confidence.toFixed(3)),
        matchedTokens: evalResult.matchedTokens,
        matchedChunkIds: evalResult.matchedChunkIds,
        trace: evalResult.trace,
      });
    }
    caseResults.push({
      caseId: item.caseId,
      question: item.question,
      answer: item.answer,
      chunks: item.chunks,
      claims: claimResults,
    });
  }
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision,
    recall,
    f1,
    pointsEstimate: f1 * 20,
    tp,
    fp,
    fn,
    tn,
    totalClaims: tp + fn,
    caseResults,
  };
}

export function compileR3ConfigYaml(config) {
  return `max_claims_per_answer: ${config.max_claims_per_answer}\nminimum_evidence_overlap: ${config.minimum_evidence_overlap}\n`;
}

export function compileR3JudgePy(rawConfig) {
  const checked = validateR3Config(rawConfig);
  if (!checked.valid) throw new Error(checked.errors[0]);
  const c = checked.config;
  const r = c.rules;
  const pyBool = value => (value ? "True" : "False");
  return `"""Generated deterministically by the RAGtron Round 3 No-Code/Low-Code workspace."""
import re

MIN_OVERLAP = ${c.minimum_evidence_overlap}
MIN_WORD_LEN = ${r.tokenOverlap.minWordLength}
MULTI_CHUNK_MODE = ${JSON.stringify(r.multiChunkMode)}
MISSING_EVIDENCE_SUPPORTED = ${pyBool(r.missingEvidenceBehavior === "supported")}
USE_TOKEN_OVERLAP = ${pyBool(r.tokenOverlap.enabled)}
INCLUDE_ANSWER = ${pyBool(r.tokenOverlap.includeAnswer)}
USE_COVERAGE = ${pyBool(r.coverageThreshold.enabled)}
MIN_COVERAGE = ${r.coverageThreshold.minRatio}
USE_EXACT_PHRASE = ${pyBool(r.exactPhrase.enabled)}
MIN_PHRASE_WORDS = ${r.exactPhrase.minWords}
USE_NUMERIC = ${pyBool(r.numericConsistency.enabled)}
REQUIRE_ALL_NUMBERS = ${pyBool(r.numericConsistency.requireAllNumbers)}
USE_DATES = ${pyBool(r.dateConsistency.enabled && r.dateConsistency.requireYears)}
USE_ENTITIES = ${pyBool(r.entityConsistency.enabled)}
REQUIRE_CODES = ${pyBool(r.entityConsistency.requireCodes)}
REQUIRE_PROPER_NOUNS = ${pyBool(r.entityConsistency.requireProperNouns)}
USE_NEGATION = ${pyBool(r.negationCheck.enabled)}
USE_CONFIDENCE = ${pyBool(r.confidenceThreshold.enabled)}
MIN_CONFIDENCE = ${r.confidenceThreshold.minScore}

STOPWORDS = {
    "the", "and", "for", "that", "with", "this", "from", "are", "was", "were",
    "has", "have", "had", "into", "must", "can", "will", "not", "but", "all",
    "its", "their", "they", "been", "being", "than", "then", "when", "what",
}
NEGATIONS = {
    "not", "no", "never", "none", "neither", "cannot", "without", "prohibited",
    "forbidden", "denied", "exempt", "unable", "except",
}
SKIP_PROPER = {
    "the", "this", "that", "applicants", "processing", "requests", "students",
    "users", "policy",
}


def _tokens(value):
    return re.findall(r"[a-z0-9]+", (value or "").lower())


def _words(value):
    return {w for w in _tokens(value) if len(w) >= MIN_WORD_LEN}


def _content_words(value):
    return {w for w in _words(value) if w not in STOPWORDS}


def _numbers(value):
    return set(re.findall(r"\\d+", value or ""))


def _years(value):
    return set(re.findall(r"\\b(?:19|20)\\d{2}\\b", value or ""))


def _codes(value):
    return {t.lower() for t in re.findall(r"\\b[A-Za-z]+-\\d+\\b", value or "")}


def _proper_nouns(value):
    return {
        m.lower() for m in re.findall(r"\\b[A-Z][a-z]{2,}\\b", value or "")
        if m.lower() not in SKIP_PROPER
    }


def _has_phrase(claim_text, evidence_text):
    tokens = _tokens(claim_text)
    ev = " ".join(_tokens(evidence_text))
    if len(tokens) < MIN_PHRASE_WORDS:
        return bool(tokens) and " ".join(tokens) in ev
    return any(" ".join(tokens[i:i + MIN_PHRASE_WORDS]) in ev for i in range(len(tokens) - MIN_PHRASE_WORDS + 1))


def _has_negation(value):
    return any(t in NEGATIONS for t in _tokens(value))


def _evaluate(claim_text, evidence_text):
    ev_words = _words(evidence_text)
    overlap = _words(claim_text) & ev_words
    content = _content_words(claim_text)
    coverage = (len(content & ev_words) / len(content)) if content else (1.0 if overlap else 0.0)
    passed = True
    scores = []

    if USE_TOKEN_OVERLAP:
        ok = len(overlap) >= MIN_OVERLAP
        passed = passed and ok
        scores.append(min(1.0, len(overlap) / max(1, MIN_OVERLAP)))

    if USE_COVERAGE:
        ok = coverage >= MIN_COVERAGE
        passed = passed and ok
        scores.append(min(1.0, coverage / MIN_COVERAGE))

    if USE_EXACT_PHRASE:
        ok = _has_phrase(claim_text, evidence_text)
        passed = passed and ok
        scores.append(1.0 if ok else 0.0)

    if USE_NUMERIC:
        claim_nums = _numbers(claim_text)
        ev_nums = _numbers(evidence_text)
        missing = claim_nums - ev_nums
        ok = (len(missing) == 0) if REQUIRE_ALL_NUMBERS else (not claim_nums or len(missing) < len(claim_nums))
        passed = passed and ok
        scores.append(1.0 if ok else 0.0)

    if USE_DATES:
        ok = _years(claim_text) <= _years(evidence_text)
        passed = passed and ok
        scores.append(1.0 if ok else 0.0)

    if USE_ENTITIES:
        ev_lower = (evidence_text or "").lower()
        ok = True
        if REQUIRE_CODES and not (_codes(claim_text) <= _codes(evidence_text)):
            ok = False
        if REQUIRE_PROPER_NOUNS and any(name not in ev_lower for name in _proper_nouns(claim_text)):
            ok = False
        passed = passed and ok
        scores.append(1.0 if ok else 0.0)

    if USE_NEGATION:
        ok = _has_negation(claim_text) == _has_negation(evidence_text)
        passed = passed and ok
        scores.append(1.0 if ok else 0.0)

    confidence = (sum(scores) / len(scores)) if scores else 0.0
    if USE_CONFIDENCE and confidence < MIN_CONFIDENCE:
        passed = False
    return passed, confidence


def judge(question, answer, chunks, claims):
    usable = [c.get("text", "") for c in (chunks or []) if isinstance(c, dict) and isinstance(c.get("text"), str) and c["text"].strip()]
    extra = [str(answer)] if (INCLUDE_ANSWER and answer) else []
    results = []
    for claim in claims:
        text = claim["text"]
        if not usable and not extra:
            supported = MISSING_EVIDENCE_SUPPORTED
        elif MULTI_CHUNK_MODE == "best_chunk" and usable:
            best = max((_evaluate(text, "\\n".join([chunk_text, *extra])) for chunk_text in usable), default=(False, 0.0))
            supported = best[0]
        else:
            supported, _ = _evaluate(text, "\\n".join([*usable, *extra]))
        results.append({"claimId": claim["claimId"], "supported": bool(supported)})
    return results
`;
}

// Pure-JS CRC-32 + STORE (method 0) ZIP builder producing an exact 2-file archive.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function buildStoredZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of files) {
    const nameBytes = encoder.encode(name);
    const dataBytes = typeof content === "string" ? encoder.encode(content) : content;
    const sum = crc32(dataBytes);
    const localHeader = new Uint8Array(30);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localParts.push(localHeader, nameBytes, dataBytes);

    const centralHeader = new Uint8Array(46);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + dataBytes.length;
  }

  const centralBytes = concatBytes(centralParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralBytes.length, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  return concatBytes([...localParts, centralBytes, eocd]);
}

export function compileR3Artifacts(rawConfig) {
  const checked = validateR3Config(rawConfig);
  if (!checked.valid) return { valid: false, errors: checked.errors };
  const judgePy = compileR3JudgePy(checked.config);
  const configYaml = compileR3ConfigYaml(checked.config);
  const encoder = new TextEncoder();
  const judgeBytes = encoder.encode(judgePy);
  const configBytes = encoder.encode(configYaml);
  if (judgeBytes.length > R3_LIMITS.maxJudgeBytes) {
    return { valid: false, errors: ["Generated judge.py exceeds the 48 KiB limit."] };
  }
  if (configBytes.length > R3_LIMITS.maxConfigBytes) {
    return { valid: false, errors: ["Generated config.yaml exceeds the 4 KiB limit."] };
  }
  const zipBytes = buildStoredZip([
    { name: "judge.py", content: judgeBytes },
    { name: "config.yaml", content: configBytes },
  ]);
  if (zipBytes.length > R3_LIMITS.maxArchiveBytes) {
    return { valid: false, errors: ["Generated archive exceeds the 64 KiB limit."] };
  }
  return {
    valid: true,
    errors: [],
    config: checked.config,
    judgePy,
    configYaml,
    zipBytes,
    sizes: {
      judgeBytes: judgeBytes.length,
      configBytes: configBytes.length,
      archiveBytes: zipBytes.length,
    },
  };
}
