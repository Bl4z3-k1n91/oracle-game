import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root=join(import.meta.dirname,"..");
const read=file=>readFileSync(join(root,file),"utf8");

test("Team Console shell keeps CLI fallback and Round 4 placeholder",()=>{
  const html=read("public/team.html");
  assert.match(html,/Download ARENA CLI/);
  assert.match(html,/team-rounds/);
  assert.match(html,/COMPATIBILITY FALLBACK/);
  assert.match(html,/team.js/);
});

test("Team Console polls authenticated R1, R2 and R3 board operations",()=>{
  const script=read("public/team.js");
  assert.match(script,/action:\s*"board"/);
  assert.match(script,/action:\s*"r2Board"/);
  assert.match(script,/action:\s*"r3Board"/);
  assert.match(script,/action:\s*"practice"/);
  assert.match(script,/action:\s*"submit"/);
  assert.match(script,/r1-chunk-size/);
  assert.match(script,/r1-reranker/);
  assert.match(script,/teamToken:\s*session\.teamToken/);
  assert.match(script,/Coming soon/);
});

test("Team Console exposes the authenticated Round 2 starter, upload, receipt and hint flow",()=>{
  const script=read("public/team.js");
  assert.match(script,/action:\s*"r2Starter"/);
  assert.match(script,/\/api\/ragtron-r2/);
  assert.match(script,/form\.append\("kind", kind\)/);
  assert.match(script,/action:\s*"r2Receipt"/);
  assert.match(script,/action:\s*"r2Hint"/);
  for(const bug of ["stale-index","case-filter","embedding-prefix","token-truncation","invalid-overlap","document-mapping","embedding-normalization","poisoned-document"]) assert.match(script,new RegExp(bug));
});

test("Round 1 practice remains server-side and uses the public practice set",()=>{
  const api=read("api/ragtron.js");
  const round=read("events/ragtron/round-one.js");
  const practice=read("ragtron/practice.py");
  assert.match(api,/practiceRound/);
  assert.match(round,/runArenaPython\("ragtron\.practice"/);
  assert.match(round,/requireTeam\(room, player, teamToken\)/);
  assert.match(practice,/practice\.jsonl/);
  assert.doesNotMatch(practice,/hidden\.jsonl/);
});

test("RAGtron browser joins enter Team Console without changing CLI handoff",()=>{
  const script=read("public/app.js");
  assert.match(script,/window\.location\.assign\("\/team\.html"\)/);
  assert.match(script,/Authenticate CLI/);
  assert.match(script,/postCliCallback/);
});
