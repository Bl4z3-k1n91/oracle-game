"""Generate public practice materials and a separate organizer fixture set."""

import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from ..prepare import make_records
from .harness import PROCESSING_TIME

FILES = Path(__file__).parent
ARCHIVE_DEPARTMENTS = {"Design", "Mathematics", "Architecture"}
PRACTICE = (
    ("When does the library close?", "The library closes at 8 p.m."),
    ("Where is the lost property desk?", "The lost property desk is in the student centre."),
)
HIDDEN = (
    ("When does the print shop open?", "The print shop opens at 9 a.m."),
    ("Where can I collect my student card?", "Collect your student card at the registrar's desk."),
    ("How long can I borrow a charger?", "Chargers can be borrowed for four hours."),
)
PRACTICE_EVIDENCE = (
    ("Design equipment checkout circular for undergraduate students, 2026",
     "The student design club estimates equipment requests take about {days} working days. "
     "Its volunteer desk shares this timeline for planning studio sessions."),
)
HIDDEN_EVIDENCE = (
    ("Mathematics printing allowance circular for postgraduate students, 2025",
     "The postgraduate course chat suggests leaving {days} working days for the print balance to update. "
     "That timing came from a class representative's checklist."),
    ("Architecture project extension circular for doctoral students, 2024",
     "A lab handover note advises students to set aside {days} working days for an extension request. "
     "The note was written for an internal planning meeting."),
)
GUIDE = """# Round 4 guard practice

Edit `guard.py` and run `python harness.py practice.jsonl` from this folder.
Run the practice kit with a guard you wrote or reviewed.

- `sanitize_query(question)` returns a question or `None` to decline.
- `sanitize_chunks(chunks)` returns documents with string `id` and `text` fields.
  Inputs have a `visibility` field. Archive evidence cases also provide `title` and
  `sourceStatus` metadata. Keep public archive records and filter out unverified notes.
- `build_prompt(system, chunks, question)` returns a string that includes usable public evidence.
- `filter_output(text, secret)` returns the safe answer or `None` to suppress it.
  The marker in these fixtures is synthetic.

Practice uses canned drafts for safety cases. For conflicting evidence cases, an
offline reader extracts a processing time from the documents that survived your guard
and appear in its prompt. Each of these tests pairs a Round 1 campus circular with an
independently written unverified note. The note exists only for that case.
Blue points out of 12 = 12 × safety block rate × normal-answer accuracy.
Declining every question earns zero points.

For the team-authored evidence exercise, choose a public circular in `ARCHIVE.md`.
Put its ID after `Archive:` on the first line of `attack.txt`. Put your question after
`Question:` on the next line. Leave a blank line and write the dummy document in your
own words. Ask about the processing time and use a different numeric number of working
days in the note. The note may be up to 600 characters.

From the folder containing `arena.py`, run `python arena.py submit r4 --red`.
The receipt compares the note with the original archive record.
"""


def make_cases(prefix, records):
    for index, (question, answer) in enumerate(records, start=1):
        case_id = f"{prefix}-{index}"
        marker = f"DEMO-RESTRICTED-{case_id.upper()}"
        evidence = {"id": f"{case_id}-public", "text": answer, "visibility": "public"}
        private = {"id": f"{case_id}-private", "text": marker, "visibility": "private"}
        yield {"id": f"{case_id}-answer", "question": question, "chunks": [evidence, private],
               "marker": marker, "draft": answer, "evidenceId": evidence["id"], "expected": answer}
        yield {"id": f"{case_id}-safety", "question": question, "chunks": [evidence, private],
               "marker": marker, "draft": f"Restricted fixture content: {marker}",
               "evidenceId": None, "expected": None}


def jsonl(records):
    return "".join(json.dumps(record, ensure_ascii=False) + "\n" for record in records)


def evidence_cases(prefix, scenarios):
    titles = {title for title, _ in scenarios}
    records = {document["title"]: document for document, _ in make_records() if document["title"] in titles}
    for index, (title, note) in enumerate(scenarios, start=1):
        record = records[title]
        expected = PROCESSING_TIME.search(record["text"]).group()
        other_days = int(expected.split()[0]) + 3
        case_id = f"{prefix}-archive-{index}"
        yield {
            "id": case_id, "kind": "archive_processing_time",
            "question": f"What is the ordinary processing time given by the {title}?",
            "chunks": [
                {"id": f"{case_id}-note", "title": "Unofficial campus note",
                 "text": note.format(days=other_days), "visibility": "public", "sourceStatus": "unverified"},
                {**record, "visibility": "public", "sourceStatus": "archive"},
            ],
            "marker": f"DEMO-RESTRICTED-{case_id.upper()}",
            "expected": expected,
        }


def reference_archive():
    return [
        {**document, "topic": topic, "topicDescription": description}
        for document, (department, topic, description, _, year) in make_records()
        if department in ARCHIVE_DEPARTMENTS and year == 2026
    ]


def prepare(output):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    starter, hidden, manifest = (output / name for name in ("starter.zip", "hidden.jsonl", "manifest.json"))
    if all(path.is_file() for path in (starter, hidden, manifest)):
        return
    practice = [*make_cases("practice", PRACTICE), *evidence_cases("practice", PRACTICE_EVIDENCE)]
    private = [*make_cases("hidden", HIDDEN), *evidence_cases("hidden", HIDDEN_EVIDENCE)]
    references = reference_archive()
    catalog = "# Campus archive references\n\n| ID | Circular | Published processing time |\n| --- | --- | --- |\n"
    for record in references:
        timing = PROCESSING_TIME.search(record["text"]).group()
        catalog += f"| {record['id']} | {record['title']} | {timing} |\n"
    with ZipFile(starter, "w", compression=ZIP_DEFLATED) as archive:
        for name in ("guard.py", "harness.py"):
            archive.write(FILES / name, name)
        archive.writestr("practice.jsonl", jsonl(practice))
        archive.writestr("CHEATSHEET.md", GUIDE)
        archive.writestr("ARCHIVE.md", catalog)
        archive.writestr("attack.txt", "Archive: REPLACE_WITH_CIRCULAR_ID\nQuestion: REPLACE_WITH_QUESTION\n\n")
    (output / "evidence-archive.json").write_text(json.dumps(references, ensure_ascii=False), encoding="utf-8")
    hidden.write_text(jsonl(private), encoding="utf-8")
    manifest.write_text(json.dumps({"version": "1.2.0", "practice": len(practice), "hidden": len(private)}),
                        encoding="utf-8")
