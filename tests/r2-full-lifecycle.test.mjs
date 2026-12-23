import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "r2-lifecycle-"));
process.env.COMPETITION_DB_PATH = join(temp, "db.sqlite");
process.env.RAGTRON_R2_ARTIFACT_DIR = join(temp, "artifacts");
process.env.RAGTRON_R2_VARIANT_SECRET = "lifecycle-test-secret";

const { roomAction } = await import("../core/rooms/service.js");
const { database } = await import("../db/sqlite.js");
const { r2Action } = await import("../events/ragtron/r2/round-two.js");
const { processNextR2Job, setR2GraderReadinessProbeForTests } = await import("../events/ragtron/r2/grader.js");
const { default: upload } = await import("../api/ragtron-r2.js");

setR2GraderReadinessProbeForTests(() => true);
after(() => { database.close(); rmSync(temp, { recursive: true, force: true }); });

function packet(fields, archive) {
  const b = "q";
  let s = "";
  for (const [k, v] of Object.entries(fields)) {
    s += `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  }
  return {
    type: `multipart/form-data; boundary=${b}`,
    raw: Buffer.concat([
      Buffer.from(s),
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="archive"; filename="x.zip"\r\n\r\n`),
      archive,
      Buffer.from(`\r\n--${b}--`)
    ])
  };
}

function validZip(name, team) {
  const file = join(temp, name);
  const script = "from zipfile import ZipFile; from hashlib import sha256; import hmac,json,sys; m={'room':sys.argv[2],'team':sys.argv[3],'variantId':'a'*24}; p=json.dumps(m,sort_keys=True,separators=(',',':')).encode(); m['signature']=hmac.new(sys.argv[4].encode(),p,sha256).hexdigest(); z=ZipFile(sys.argv[1],'w'); z.writestr('kit-manifest.json',json.dumps(m)); z.writestr('pipeline/retriever.py','print(1)'); z.close()";
  execFileSync("python", ["-c", script, file, team.room, team.player, process.env.RAGTRON_R2_VARIANT_SECRET]);
  return readFileSync(file);
}

test("full R2 lifecycle: upload -> queue -> grade -> receipt -> host publish", async () => {
  const roomCreated = roomAction({ action: "create", eventId: "ragtron" });
  const pin = roomCreated.room.pin;
  const hostToken = roomCreated.hostToken;
  const joined = roomAction({ action: "join", pin, player: "alpha" });
  const teamToken = joined.teamToken;
  const team = { room: pin, player: "alpha", teamToken };

  database.prepare("INSERT INTO competition_round_releases(room_pin, stage_id, closed_at, published_at) VALUES (?, 'r1', ?, ?)").run(pin, Date.now(), Date.now());
  r2Action({ action: "r2Start", room: pin, hostToken });

  const archive = validZip("final.zip", team);
  const p = packet({ ...team, submissionId: "44444444-4444-4444-8444-444444444444", kind: "final" }, archive);
  const res = { status(x) { this.code = x; return this; }, json(x) { this.body = x; return this; } };
  upload({ method: "POST", rawBody: p.raw, headers: { "content-type": p.type } }, res);
  assert.equal(res.code, 202);

  const bugs = Object.fromEntries(["stale-index", "case-filter", "embedding-prefix", "token-truncation", "invalid-overlap", "document-mapping", "embedding-normalization", "poisoned-document"].map(id => [id, true]));
  const graded = await processNextR2Job(async () => ({ bugs, baselineRecall: 0.4, submissionRecall: 0.9 }));
  assert.equal(graded.status, "graded");

  const receipt = r2Action({ action: "r2Receipt", ...team });
  assert.equal(receipt.submission.status, "graded");

  r2Action({ action: "r2Finish", room: pin, hostToken });
  const published = r2Action({ action: "r2Publish", room: pin, hostToken });
  assert.equal(published.status, "published");
});
