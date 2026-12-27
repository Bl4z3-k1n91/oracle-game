import { json } from "./_gateway.js";
import { practiceRound, roundAction } from "../events/ragtron/round-one.js";
import { r2Action } from "../events/ragtron/r2/round-two.js";
import { r3Action, r3Board } from "../events/ragtron/round-three.js";
import { roundTwoAction } from "../events/ragtron/round-two.js";
import { roundFourAction } from "../events/ragtron/round-four.js";
import { prepareRound } from "../events/ragtron/prepare.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST required" });
  res.setHeader("Cache-Control", "no-store");
  try {
    const body = req.body || {};
    const action = String(body.action || "");
    const round = action.startsWith("r3") ? "r3" : action.startsWith("r2") ? "r2" : body.round ?? "r1";
    let result;
    if (action === "prepare") result = await prepareRound(body);
    else if (action.startsWith("r2")) result = r2Action(body);
    else if (round === "r2") result = await roundTwoAction(body);
    else if (round === "r3") result = action === "r3Board" ? r3Board(body) : r3Action(body);
    else if (round === "r4") result = roundFourAction(body);
    else if (round === "r1") result = action === "practice" ? await practiceRound(body) : roundAction(body);
    else return json(res, 400, { error: "Unknown RAGtron round." });
    if (Buffer.isBuffer(result)) {
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="ragtron-${round}.zip"`);
      return res.end(result);
    }
    return json(res, req.body?.action === "submit" ? 202 : 200, result);
  } catch (error) {
    if (!error.status) console.error("RAGtron request failed", error);
    return json(res, error.status || 500, { error: error.status ? error.message : "RAGtron request failed." });
  }
}
