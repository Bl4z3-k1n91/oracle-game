import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const overlayRoot = path.resolve(process.env.RAGTRON_R2_OVERLAY_DIR || path.join(projectRoot, "temp", "overlays"));

function overlayPath(roomPin, teamName) {
  const dir = path.join(overlayRoot, roomPin);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${teamName}.json`);
}

function signOverlayPayload(payload) {
  return createHmac("sha256", process.env.RAGTRON_R2_VARIANT_SECRET || "").update(JSON.stringify({ room_pin: payload.room_pin, team_name: payload.team_name, starter_version: payload.starter_version, issued_at: payload.issued_at })).digest("hex");
}

function writeStarterOverlay(roomPin, teamName, starterVersion) {
  const payload = { room_pin: roomPin, team_name: teamName, starter_version: starterVersion, issued_at: Date.now() };
  payload.signature = signOverlayPayload(payload);
  writeFileSync(overlayPath(roomPin, teamName), JSON.stringify(payload), { mode: 0o600 });
  return payload;
}

function verifyStarterOverlay(roomPin, teamName) {
  try {
    const overlay = JSON.parse(readFileSync(overlayPath(roomPin, teamName), "utf8"));
    const expected = signOverlayPayload({ room_pin: overlay.room_pin, team_name: overlay.team_name, starter_version: overlay.starter_version, issued_at: overlay.issued_at });
    return typeof overlay.signature === "string" && expected === overlay.signature;
  } catch {
    return false;
  }
}

export { overlayPath, signOverlayPayload, writeStarterOverlay, verifyStarterOverlay };
