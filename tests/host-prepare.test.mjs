import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..");
const read = file => readFileSync(join(root, file), "utf8");

test("Host dashboard exposes preparation controls for Rounds 1, 2 and 3", () => {
  const html = read("public/host.html");
  const script = read("public/host.js");
  assert.match(html, /id="r1-prepare"/);
  assert.match(html, /id="r2-prepare"/);
  assert.match(html, /id="r3-prepare"/);
  assert.match(script, /action: "prepare"/);
  assert.match(script, /round: "r1"/);
  assert.match(script, /round: "r2"/);
  assert.match(script, /round: "r3"/);
});

test("Preparation API requires a host and separates kit generation from R2 grader verification", () => {
  const api = read("api/ragtron.js");
  const prepare = read("events/ragtron/prepare.js");
  assert.match(api, /prepareRound/);
  assert.match(prepare, /requireHost\(room, hostToken\)/);
  assert.match(prepare, /ragtron\.prepare/);
  assert.match(prepare, /isR2GraderReady/);
});
