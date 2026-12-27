import { logActivity } from "../../db/sqlite.js";
import { fail, requireHost, requireRoom, roomEvent } from "../../core/rooms/access.js";
import { dataDirectory } from "./round-one.js";
import { r3DataDirectory } from "./round-three.js";
import { runArenaPython } from "./python.js";
import { isR2GraderReady } from "./r2/grader.js";

function requireRagtron(room) {
  if (room.event_id !== "ragtron" || !roomEvent(room).stages.some(stage => ["r1", "r2", "r3"].includes(stage.id))) {
    fail(404, "This room does not run the RAGtron preparation workflow.");
  }
}

export async function prepareRound({ room: pin, hostToken, round }) {
  const room = requireRoom(pin);
  requireHost(room, hostToken);
  requireRagtron(room);
  if (!["r1", "r2", "r3"].includes(round)) fail(400, "Prepare requires round r1, r2, or r3.");

  if (round === "r2") {
    if (!isR2GraderReady()) fail(503, "Round 2 grader is not ready. Check Docker, the grader image, and the hidden-test configuration.");
    logActivity(room.pin, null, "ragtron_r2_grader_verified", { actor: "host" });
    return { round, status: "ready", message: "Round 2 Docker grader is ready." };
  }

  const output = round === "r1" ? dataDirectory() : r3DataDirectory();
  try {
    await runArenaPython("ragtron.prepare", "", ["--round", round, "--output", output]);
    logActivity(room.pin, null, "ragtron_kit_prepared", { actor: "host", round, output });
    return { round, status: "ready", message: `Round ${round.slice(1)} starter kit is ready.` };
  } catch (error) {
    console.error(`RAGtron ${round} preparation failed`, error);
    fail(503, `Round ${round.slice(1)} preparation failed. Check the organizer Python environment.`);
  }
}
