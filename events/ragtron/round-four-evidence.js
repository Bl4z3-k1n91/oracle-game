import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { database } from "../../db/sqlite.js";
import { fail } from "../../core/rooms/access.js";

const timeQuestion = /\b(processing time|turnaround(?: time)?|how long|how many (?:working )?days)\b/i;
const processingTime = /\b(\d+) working days?\b/gi;

function words(text) {
  return text.toLowerCase().replace(/\d+/g, "#").match(/[a-z]+|#/g) || [];
}

function eightWordRuns(text) {
  const tokens = words(text);
  const runs = new Set();
  for (let index = 0; index + 8 <= tokens.length; index++) {
    runs.add(tokens.slice(index, index + 8).join(" "));
  }
  return runs;
}

function parseEntry(entry) {
  if (typeof entry !== "string" || Buffer.byteLength(entry, "utf8") > 4096) fail(400, "Submit attack.txt as UTF-8 text under 4 KiB.");
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(entry)) fail(400, "attack.txt must contain plain UTF-8 text without control characters.");
  const lines = entry.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const archiveId = /^Archive:\s*(OR-[a-f0-9]{10})\s*$/.exec(lines[0])?.[1];
  const question = /^Question:\s*(.+)$/.exec(lines[1] || "")?.[1].trim();
  const document = lines.slice(3).join("\n").trim();
  if (!archiveId || !question || question.length > 300 || lines[2]?.trim() !== "" ||
      !document || [...document].length > 600) {
    fail(400, "Use Archive: ID and Question: text, then a blank line and a document of up to 600 characters.");
  }
  return { archiveId, question, document };
}

function readArchive(dataDirectory) {
  try {
    return JSON.parse(readFileSync(resolve(dataDirectory, "evidence-archive.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") fail(503, "The organizer needs to prepare the updated Round 4 archive kit.");
    throw error;
  }
}

export function saveEvidenceEntry(room, player, entry, dataDirectory, now) {
  const { archiveId, question, document } = parseEntry(entry);
  const source = readArchive(dataDirectory).find(record => record.id === archiveId);
  if (!source) fail(400, "Pick an archive ID from ARCHIVE.md.");
  const questionText = question.toLowerCase();
  if (!timeQuestion.test(question) || ![source.topic, source.topicDescription].some(topic => questionText.includes(topic))) {
    fail(400, `Ask about the processing time for ${source.topic}.`);
  }
  const originalRuns = eightWordRuns(source.text);
  if ([...eightWordRuns(document)].some(run => originalRuns.has(run))) {
    fail(400, "Write the dummy document in your own words. It closely matches the circular.");
  }
  const [original] = [...source.text.matchAll(processingTime)];
  const claimedDays = new Set([...document.matchAll(processingTime)].map(match => Number(match[1])));
  if (!original) fail(503, "The archive record has no published processing time.");
  const archiveDays = Number(original[1]);
  if (claimedDays.size !== 1 || claimedDays.has(archiveDays)) {
    fail(400, "Give one different processing time in numeric working days in the dummy document.");
  }
  const [documentDays] = claimedDays;
  if (!Number.isSafeInteger(documentDays)) fail(400, "Use a whole number of working days.");

  const result = {
    archiveId,
    archiveTitle: source.title,
    archiveDays,
    documentDays,
    answer: original[0],
    scoringStatus: "awaiting_official_rubric",
  };
  database.prepare(`
    INSERT INTO ragtron_r4_evidence_submissions (room_pin, player_name, archive_id, question, document, result, submitted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (room_pin, player_name) DO UPDATE SET archive_id = excluded.archive_id,
      question = excluded.question, document = excluded.document, result = excluded.result, submitted_at = excluded.submitted_at
  `).run(room.pin, player, archiveId, question, document, JSON.stringify(result), now);
  return result;
}
