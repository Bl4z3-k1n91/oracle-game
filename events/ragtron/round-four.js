import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, requireTeamStage, roomEvent } from "../../core/rooms/access.js";

const defaultData = fileURLToPath(new URL("../../data/private/ragtron/r4/", import.meta.url));

export function roundFourAction({ action, room: pin, player, teamToken }) {
  if (action !== "starter") fail(400, "Unknown Round 4 action.");
  const room = requireTeamStage(pin, player, teamToken, "r4");
  if (room.event_id !== "ragtron" || !roomEvent(room).stages.some(stage => stage.id === "r4")) {
    fail(404, "This room does not run Round 4.");
  }

  const starter = resolve(process.env.RAGTRON_R4_DATA_DIR || defaultData, "starter.zip");
  try {
    return readFileSync(starter);
  } catch (error) {
    if (error.code === "ENOENT") fail(503, "The organizer needs to prepare the Round 4 starter kit.");
    throw error;
  }
}
