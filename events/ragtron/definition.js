import { defineEvent } from "../../core/events/registry.js";

export const ragtronEvent = defineEvent({
  id: "ragtron",
  name: "RAGtron: The Trial of ORACLE",
  version: "1.2.0",
  description: "Restore ORACLE’s campus archive through search, pipeline repair, and answer verification.",
  stages: [
    { id: "r1", name: "Rebuild the Memory", durationSeconds: 40 * 60, maxPoints: 15 },
    { id: "r2", name: "Find the Sabotage", durationSeconds: 45 * 60, maxPoints: 20, dependencies: ["r1"] },
    { id: "r3", name: "Hallucination Court", durationSeconds: 45 * 60, maxPoints: 20, dependencies: ["r2"] },
    { id: "r4", name: "Red vs Blue", durationSeconds: 45 * 60, maxPoints: 20, dependencies: ["r3"] },
  ]
});
