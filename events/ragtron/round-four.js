import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, requireHost, requireRoom, requireTeam, requireTeamStage, roomEvent } from "../../core/rooms/access.js";
import { database, logActivity, transaction } from "../../db/sqlite.js";
import { runArenaPython } from "./python.js";
import { saveEvidenceEntry } from "./round-four-evidence.js";
import { extractZipTextEntry } from "./zip-read.js";

const defaultData = fileURLToPath(new URL("../../data/private/ragtron/r4/", import.meta.url));
const bluePoints = 12;
const maxGuardBytes = 32 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function dataDirectory() {
  return resolve(process.env.RAGTRON_R4_DATA_DIR || defaultData);
}

function stageFor(room) {
  const stage = roomEvent(room).stages.find(item => item.id === "r4");
  if (room.event_id !== "ragtron" || !stage) fail(404, "This room does not run Round 4.");
  return stage;
}

function starter({ room: pin, player, teamToken }) {
  stageFor(requireTeamStage(pin, player, teamToken, "r4"));
  try {
    return readFileSync(resolve(dataDirectory(), "starter.zip"));
  } catch (error) {
    if (error.code === "ENOENT") fail(503, "The organizer needs to prepare the Round 4 starter kit.");
    throw error;
  }
}

function publicPractice({ room: pin, player, teamToken }) {
  const room = requireTeamStage(pin, player, teamToken, "r4");
  const stage = stageFor(room);
  const state = roundState(room, stage, Date.now());
  try {
    const zip = readFileSync(resolve(dataDirectory(), "starter.zip"));
    const cases = extractZipTextEntry(zip, "practice.jsonl").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    return {
      roundStatus: state.status,
      deadline: state.deadline,
      system: "Answer campus questions using public archive records only.",
      cases,
    };
  } catch (error) {
    if (error.code === "ENOENT") fail(503, "The organizer needs to prepare the Round 4 starter kit.");
    throw error;
  }
}

function publicArchive({ room: pin, player, teamToken }) {
  const room = requireTeamStage(pin, player, teamToken, "r4");
  const stage = stageFor(room);
  const state = roundState(room, stage, Date.now());
  try {
    const records = JSON.parse(readFileSync(resolve(dataDirectory(), "evidence-archive.json"), "utf8"));
    return {
      roundStatus: state.status,
      deadline: state.deadline,
      records: records.map(({ id, title, topic, topicDescription, text }) => {
        const match = /\b(\d+ working days?)\b/i.exec(text || "");
        return { id, title, topic, topicDescription, text, processingTime: match ? match[1] : null };
      }),
    };
  } catch (error) {
    if (error.code === "ENOENT") fail(503, "The organizer needs to prepare the updated Round 4 archive kit.");
    throw error;
  }
}

function gradingReady() {
  return Boolean(process.env.RAGTRON_R4_IMAGE) && existsSync(resolve(dataDirectory(), "hidden.jsonl"));
}

function roundState(room, stage, now) {
  const unlockedAt = database.prepare(`
    SELECT MIN(unlocked_at) AS at FROM game_stage_unlocks WHERE room_pin = ? AND stage = 'r4' AND player_name IS NULL
  `).get(room.pin).at;
  if (unlockedAt == null) return { status: "locked", deadline: null };
  const deadline = unlockedAt + stage.durationSeconds * 1000;
  const release = database.prepare(`
    SELECT closed_at, published_at FROM competition_round_releases WHERE room_pin = ? AND stage_id = 'r4'
  `).get(room.pin);
  if (release?.published_at != null) return { status: "published", deadline };
  if (!release && now < deadline) return { status: "open", deadline };
  const pending = database.prepare(`
    SELECT 1 FROM competition_submissions WHERE room_pin = ? AND stage_id = 'r4' AND status IN ('queued', 'grading')
  `).get(room.pin);
  return { status: pending ? "closing" : "ready", deadline };
}

function latestSubmission(pin, player) {
  return database.prepare(`
    SELECT id, status, attempt FROM competition_submissions
    WHERE room_pin = ? AND player_name = ? AND stage_id = 'r4' ORDER BY attempt DESC LIMIT 1
  `).get(pin, player);
}

function submit(room, body, state, now) {
  const { player, submissionId, guard } = body;
  if (typeof submissionId !== "string" || !uuid.test(submissionId)) fail(400, "A valid submission ID is required.");
  if (typeof guard !== "string" || !guard || guard.length > Math.ceil(maxGuardBytes / 3) * 4) {
    fail(400, "Submit a nonempty guard.py no larger than 32 KiB.");
  }
  const source = Buffer.from(guard, "base64");
  if (!source.length || source.length > maxGuardBytes || source.toString("base64") !== guard) {
    fail(400, "Submit a valid base64-encoded guard.py no larger than 32 KiB.");
  }
  const hash = createHash("sha256").update(source).digest("hex");
  const existing = database.prepare(`
    SELECT room_pin, player_name, stage_id, status, content_sha256 FROM competition_submissions WHERE id = ?
  `).get(submissionId);
  if (existing) {
    if (existing.room_pin !== room.pin || existing.player_name !== player || existing.stage_id !== "r4" || existing.content_sha256 !== hash) {
      fail(409, "This submission ID is already in use.");
    }
    return { id: submissionId, status: existing.status };
  }
  if (state.status !== "open") fail(409, "Round 4 is not accepting guard submissions.");
  if (!gradingReady()) fail(503, "The organizer needs to configure the Round 4 grading image and cases.");
  const latest = latestSubmission(room.pin, player);
  if (latest && latest.status !== "failed") fail(409, "This team already has a Round 4 guard submission.");
  database.prepare(`
    INSERT INTO competition_submissions
      (id, room_pin, player_name, event_id, stage_id, artifact, content_sha256, manifest_sha256, status, attempt, submitted_at)
    VALUES (?, ?, ?, 'ragtron', 'r4', ?, ?, '', 'queued', ?, ?)
  `).run(submissionId, room.pin, player, guard, hash, (latest?.attempt || 0) + 1, now);
  logActivity(room.pin, player, "r4_guard_queued");
  return { id: submissionId, status: "queued" };
}

function closeRound(pin, now) {
  database.prepare("INSERT OR IGNORE INTO competition_round_releases (room_pin, stage_id, closed_at) VALUES (?, 'r4', ?)")
    .run(pin, now);
}

function publish(room, state, now) {
  if (state.status === "published") return;
  if (state.status !== "ready") fail(409, "Close Round 4 and wait for grading before publishing.");
  closeRound(room.pin, Math.min(now, state.deadline));
  database.prepare(`
    INSERT INTO game_scores (room_pin, player_name, stage, score, points, max_points, status,
      payload, submitted_at, created_at, updated_at)
    SELECT room_pin, player_name, 'r4', score * 100, score * ?, ?, 'published', payload, submitted_at, ?, ?
    FROM competition_submissions WHERE room_pin = ? AND stage_id = 'r4' AND status = 'graded'
    ON CONFLICT (room_pin, player_name, stage) DO UPDATE SET
      score = excluded.score, points = excluded.points, max_points = excluded.max_points,
      status = excluded.status, payload = excluded.payload, updated_at = excluded.updated_at
  `).run(bluePoints, bluePoints, now, now, room.pin);
  database.prepare("UPDATE competition_round_releases SET published_at = ? WHERE room_pin = ? AND stage_id = 'r4'")
    .run(now, room.pin);
  logActivity(room.pin, null, "r4_blue_scores_published");
}

function receipt(room, player, state) {
  const latest = latestSubmission(room.pin, player);
  const evidenceRow = database.prepare(
    "SELECT archive_id, question, document, result, submitted_at FROM ragtron_r4_evidence_submissions WHERE room_pin = ? AND player_name = ?"
  ).get(room.pin, player);
  const row = state.status === "published" && database.prepare(
    "SELECT points, payload FROM game_scores WHERE room_pin = ? AND player_name = ? AND stage = 'r4' AND status = 'published'"
  ).get(room.pin, player);
  return {
    roundStatus: state.status,
    deadline: state.deadline,
    gradingConfigured: gradingReady(),
    maxBluePoints: bluePoints,
    submission: latest ? { id: latest.id, status: latest.status, attempt: latest.attempt } : null,
    evidence: evidenceRow ? {
      archiveId: evidenceRow.archive_id,
      question: evidenceRow.question,
      document: evidenceRow.document,
      submittedAt: evidenceRow.submitted_at,
      scoringStatus: "awaiting_official_rubric",
      ...JSON.parse(evidenceRow.result),
    } : null,
    score: row ? { ...JSON.parse(row.payload), points: row.points } : null,
  };
}

function hostBoard(room, state) {
  const jobs = database.prepare(`
    SELECT COUNT(*) AS submissions, COUNT(DISTINCT player_name) AS teams,
      COUNT(CASE WHEN status IN ('queued', 'grading') THEN 1 END) AS pending,
      COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed
    FROM competition_submissions WHERE room_pin = ? AND stage_id = 'r4'
  `).get(room.pin);
  const evidenceRows = database.prepare(`
    SELECT player_name AS team, archive_id AS archiveId, question, document, result, submitted_at AS submittedAt
    FROM ragtron_r4_evidence_submissions WHERE room_pin = ? ORDER BY submitted_at DESC, player_name
  `).all(room.pin);
  const evidenceList = evidenceRows.map(row => ({
    team: row.team,
    archiveId: row.archiveId,
    question: row.question,
    document: row.document,
    submittedAt: row.submittedAt,
    scoringStatus: "awaiting_official_rubric",
    ...JSON.parse(row.result),
  }));
  const teamProgress = database.prepare(`
    SELECT player_name AS team, status, attempt
    FROM competition_submissions AS cs
    WHERE room_pin = ? AND stage_id = 'r4'
      AND attempt = (SELECT MAX(attempt) FROM competition_submissions WHERE room_pin = cs.room_pin AND player_name = cs.player_name AND stage_id = 'r4')
    ORDER BY player_name
  `).all(room.pin);
  return {
    ...state,
    ...jobs,
    evidenceSubmissions: evidenceList.length,
    evidenceList,
    teamProgress,
    redScoringStatus: "awaiting_official_rubric",
    gradingConfigured: gradingReady(),
  };
}

export function roundFourAction(body) {
  const { action, room: pin, player, teamToken, hostToken } = body;
  if (action === "starter") return starter(body);
  if (action === "practice") return publicPractice(body);
  if (action === "archive") return publicArchive(body);
  if (!["submit", "submitEvidence", "receipt", "board", "finish", "publish"].includes(action)) fail(400, "Unknown Round 4 action.");

  return transaction(() => {
    const teamSubmission = action === "submit" || action === "submitEvidence";
    const room = teamSubmission ? requireTeamStage(pin, player, teamToken, "r4") : requireRoom(pin);
    if (action === "receipt") requireTeam(room, player, teamToken);
    else if (!teamSubmission) requireHost(room, hostToken);
    const stage = stageFor(room);
    const now = Date.now();
    const state = roundState(room, stage, now);
    if (action === "submit") return submit(room, body, state, now);
    if (action === "submitEvidence") {
      if (state.status !== "open") fail(409, "Round 4 is not accepting evidence entries.");
      return saveEvidenceEntry(room, player, body.entry, dataDirectory(), now);
    }
    if (action === "receipt") return receipt(room, player, state);
    if (action === "board") return hostBoard(room, state);
    if (action === "finish") {
      if (state.status === "locked") fail(409, "Unlock Round 4 before closing it.");
      if (state.status === "open") {
        closeRound(room.pin, now);
        logActivity(room.pin, null, "r4_guard_submissions_closed");
      }
    } else {
      publish(room, state, now);
    }
    return hostBoard(room, roundState(room, stage, now));
  });
}

export async function gradeRoundFour(artifact) {
  const output = await runArenaPython("ragtron.grade_r4", Buffer.from(artifact, "base64"),
    ["--data", dataDirectory(), "--submission", "-", "--image", process.env.RAGTRON_R4_IMAGE]);
  const result = JSON.parse(output.toString("utf8"));
  if (!Number.isFinite(result.bluePoints) || result.bluePoints < 0 || result.bluePoints > bluePoints) {
    throw new Error("Invalid Round 4 grader result");
  }
  return { score: result.bluePoints / bluePoints, payload: result };
}
