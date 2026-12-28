#!/usr/bin/env node
/**
 * Create a real local R3/R4 manual-testing room through the actual authenticated APIs.
 * Zero direct SQLite writes and zero fake scores.
 *
 * Usage:
 *   node scripts/seed-r3-r4-demo-room.mjs [http://localhost:3000] [DemoTeam]
 */
const base = (process.argv[2] || process.env.RAGTRON_SERVER || "http://localhost:3000").replace(/\/$/, "");
const teamName = process.argv[3] || "DemoTeam";

async function post(route, body) {
  const res = await fetch(`${base}/api/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${route} ${body.action} failed (${res.status}): ${data.error || JSON.stringify(data)}`);
  return data;
}

const created = await post("room", { action: "create", eventId: "ragtron" });
const pin = created.room.pin;
const hostToken = created.hostToken;
const joined = await post("room", { action: "join", pin, player: teamName });

// Advance legitimately through R1 -> R2 -> R3 open so Round 3 is immediately testable in Chrome.
await post("room", { action: "start", pin, hostToken });
await post("ragtron", { action: "finish", round: "r1", room: pin, hostToken });
await post("room", { action: "unlock", pin, hostToken, stage: "r2" });
await post("ragtron", { action: "finish", round: "r2", room: pin, hostToken });
await post("ragtron", { action: "r3Start", round: "r3", room: pin, hostToken });

console.log("\n=== RAGtron Local R3/R4 Manual Testing Room Ready ===");
console.log(`Room PIN:       ${pin}`);
console.log(`Team Name:      ${teamName}`);
console.log(`Host URL:       ${base}/host.html`);
console.log(`Participant:    ${base}/ragtron-workspace.html`);
console.log("\nTo connect Host Dashboard in Chrome DevTools Console:");
console.log(`  sessionStorage.setItem("competition-host-session", '${JSON.stringify({ pin, hostToken })}'); location.reload();`);
console.log("\nTo connect Participant Workspace in Chrome DevTools Console:");
console.log(`  sessionStorage.setItem("competition-session", '${JSON.stringify({ room: pin, player: teamName, teamToken: joined.teamToken })}'); location.reload();`);
console.log("\nOr sign in manually at /ragtron-workspace.html with a new team name and Room PIN.");
console.log("Round 3 is OPEN now. After publishing R3 on Host Dashboard, click 'Unlock Round 4' for R4 Red & Blue.\n");
