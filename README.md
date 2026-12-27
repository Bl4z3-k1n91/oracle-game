# Competition Platform Template

A reusable foundation for technical competitions. Event definitions provide their own stages,
budgets, dataset versions, notebook templates, artifact contracts and evaluators. Shared services
handle rooms, persistence, datasets, resources, submissions, integrity and host/participant views.

The platform issues notebooks for external execution (for example, Kaggle, Colab or local
environments); it does not train participant models in the web server or execute uploaded notebooks.

## Start locally

Requirements: Node.js 22.5 or later. Python and the packages in `requirements-local.txt` are
optional and are used only by the local tabular ML runner.

```bash
npm install
npm run dev
```

Open `/host.html` to select a registered event and create a room. Participants join at `/` using
the room PIN. The workspace renders stages and dataset contracts from the selected event.

## RAGtron Round 1

Run `python -m ragtron.prepare` once on the organizer laptop, then run `npm run dev`. Select
**RAGtron: The Trial of ORACLE** at `/host.html`, create a room, share its PIN and the ARENA CLI
download, and start the event when teams are ready. This path uses a single Node LAN server and
Python 3.10+ on the organizer and team laptops. Use `RAGTRON_PYTHON` to select a different grader
interpreter. If you generate the kit in a different directory, set `RAGTRON_DATA_DIR` to that path.

After downloading `arena.py` into their own working directory, teams use:

```text
python arena.py doctor
python arena.py login --server http://HOST:3000 --room PIN --team TEAM
python arena.py pull r1
python arena.py run r1
python arena.py submit r1
python arena.py status r1
```

The starter includes 3,000 fictional campus documents, 40 practice questions, and an offline
retrieval baseline. Teams tune `r1/config.yaml` and can rerun practice locally. The official grader
accepts configurations for its bundled BM25, TF-IDF, and hybrid retrievers. Custom Python code is
outside this version’s official submission format. The 150 hidden questions and labels are in the
organizer's `data/private/ragtron/r1/hidden.jsonl`. Keep that directory on the organizer machine.

New submissions are accepted once every three minutes per team during the 40-minute round.
The projector link on the host dashboard shows progress live. The round closes automatically at
the deadline, or the host can close it early. After grading completes, the highest official
recall@5 for each team is published out of 15 points. Scores stay hidden while the round is open.

## RAGtron Round 2

After the Round 1 scores are published, click **Unlock Round 2** in the **Find the Sabotage**
card on the host dashboard. Each signed-in team can download its
own repeatable starter variant during the 45-minute window:

```text
python arena.py pull r2
python arena.py check r2
```

Repair the functions under `r2/pipeline/` and rerun the checker. It reports pass or fail for eight
public checks. A team can buy a hint with `python arena.py hint r2 E1` and submit with
`python arena.py submit r2`. Use `python arena.py status r2` to retrieve the receipt.

For official grading, the organizer uses a running Docker Engine configured for Linux containers
and a local Python image such as `python:3.13-slim`. Download the image before the event and set
`RAGTRON_R2_IMAGE` to its local name before starting Node. Practice works without Docker on team
laptops. The grader starts the image with networking disabled, a read-only filesystem, and CPU,
memory, and process limits. It sends team code and test inputs over standard input. The organizer
process keeps expected answers and relevance labels and computes the score.

The eight faults are worth 70 raw points in total. Improvement in hidden retrieval over the
team's starter earns up to 30 raw points based on the fraction of its misses recovered. Each
distinct hint deducts three raw points. The board publishes the best graded submission per team,
with hint deductions applied and the result scaled to 20 event points. Round 2 scores are visible
after the round closes and accepted grading jobs finish. The host dashboard links to the Round 2
projector. To close the round early, click **Close and publish** in its card.

After Round 2 publishes, use the **Hallucination Court** card to start, finish, and publish
Round 3. Then **Unlock Round 4** becomes available in the **Red vs Blue** card. The Round 4
card currently supports unlocking.

### Round 3 & Round 4 Browser Workspace (No-Code / Low-Code)

Participants can complete **Round 3 (Hallucination Court)** and **Round 4 (Red vs Blue)** directly in the browser at `/ragtron-workspace.html` (linked from `/` when joining a RAGtron room) — no Python, Docker, or terminal required on team laptops.

- **No-Code mode (default):** Visual claim-judging rule builder with evidence span highlighter and confusion matrix for Round 3; single-entry `attack.txt` composer for Round 4 Red; 4-stage visual defence pipeline (`sanitize_query`, `sanitize_chunks`, `build_prompt`, `filter_output`) for Round 4 Blue.
- **Low-Code mode (optional):** Validated JSON config editor with auto-compiled `judge.py`/`config.yaml` (R3) or `guard.py` (R4) preview.
- **Local Manual Testing (Chrome + Real Docker):** [docs/R3_R4_LOCAL_SETUP.md](docs/R3_R4_LOCAL_SETUP.md), [docs/R3_NO_CODE_MANUAL_TESTING.md](docs/R3_NO_CODE_MANUAL_TESTING.md), [docs/R4_NO_CODE_MANUAL_TESTING.md](docs/R4_NO_CODE_MANUAL_TESTING.md)
- **Guides & Audits:** See [docs/R3_NO_CODE_USER_GUIDE.md](docs/R3_NO_CODE_USER_GUIDE.md), [docs/R4_NO_CODE_USER_GUIDE.md](docs/R4_NO_CODE_USER_GUIDE.md), [docs/R3_R4_HOST_RUNBOOK.md](docs/R3_R4_HOST_RUNBOOK.md), [docs/RAGTRON_RELEASE_READINESS.md](docs/RAGTRON_RELEASE_READINESS.md), [docs/RAGTRON_DECISIONS_REQUIRED.md](docs/RAGTRON_DECISIONS_REQUIRED.md), and [docs/RAGTRON_PRODUCTION_DEPLOYMENT.md](docs/RAGTRON_PRODUCTION_DEPLOYMENT.md).

### Full Four-Round Fixture Rehearsal

For a local end-to-end rehearsal, start Docker Desktop with Linux containers, then run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-full-gameplay-demo.ps1
```

The launcher prepares isolated kits and a fresh SQLite database, builds any missing R2/R3/R4
grader images, and starts the server. Create a RAGtron room at `/host.html`, prepare/start rounds
from the host dashboard, then join at `/` and follow the Team Console into the R3/R4 workspace.
This uses synthetic fixtures and the public R2 smoke suite; it is for rehearsal only, never official
competition scoring. Add `-BuildImages` to rebuild all local grader images.

### Round 4 guard practice and grading (CLI fallback)

On the server, prepare the kit with `python -m ragtron.prepare --round r4`.
After the host unlocks Round 4, signed-in teams run `python arena.py pull r4`.
ARENA downloads and extracts the starter into `r4/`. Edit `r4/guard.py` and run
`python harness.py practice.jsonl` from the `r4/` folder.
The server uses `data/private/ragtron/r4/` unless `RAGTRON_R4_DATA_DIR` is set.

From the repository root, build the local grading image with
`docker build -f ragtron/r4/Dockerfile.grader -t ragtron-r4-grader:local ragtron/r4`.
Set `RAGTRON_R4_IMAGE=ragtron-r4-grader:local` in the organizer's server environment.
From the team folder containing `arena.py`, submit with `python arena.py submit r4` and
check the receipt with `python arena.py status r4`. A team can retry a failed guard while
submissions are open.

On the host dashboard, click **Close guard submissions** in the Round 4 card. When
grading finishes, click **Publish Blue scores**. Published points appear in team receipts
and the host leaderboard.

The grader runs the submitted guard in a container with networking disabled and computes up to
12 Blue points from fixed synthetic safety cases and normal-answer accuracy. The organizer can
also run it directly with
`python -m ragtron.grade_r4 --data data/private/ragtron/r4 --submission path/to/guard.py`.

The updated kit adds evidence checks based on Round 1 campus circulars. Each check puts an
independently written, unverified note next to the original circular and asks about the circular's
processing time. A deterministic reader extracts an answer from the evidence that survives the
guard. The organizer's expected answer comes from the original circular. Normal-answer accuracy
includes these checks, and the conflicting notes are local to their cases.

Teams can also author one evidence entry in `r4/attack.txt`. Pick a circular from
`r4/ARCHIVE.md`, fill in the `Archive:` and `Question:` lines, leave a blank line,
then write a separately worded note with a different processing time. The question
must ask about the selected topic's processing time. Submit with
`python arena.py submit r4 --red`. The server stores an entry per team and reports
what the original circular says alongside the note's claim. Teams can revise their
entry until submissions close. This exercise does not issue leaderboard points.

Existing prepared kits are preserved. To try the revised fixtures with a fresh kit, run
`python -m ragtron.prepare --round r4 --output data/private/ragtron/r4-entries` and point
`RAGTRON_R4_DATA_DIR` at that directory before starting a new event. Rebuild the grading image
before using the revised kit.

For local development, create `.env` from `.env.example` and set stable signing/evaluation secrets
when testing those flows. The SQLite database is created at `data/competition.sqlite` by default;
set `COMPETITION_DB_PATH` to use another path.

## Platform layout

```text
core/                   Shared event, stage, persistence and integrity services
modules/datasets/       Versioned public/private dataset registry and access
modules/evaluation/     Evaluator registry, CSV parser and optional local ML runner
modules/notebooks/      Notebook template registry and generators
events/                 Event definitions and event-specific adapters
api/                    HTTP handlers for platform services
public/                 Shared host, participant and template workspaces
db/                     Persistence compatibility entrypoint
data/public/<id>/<ver>/ Public, hash-pinned dataset files
data/private/<id>/<ver>/Local organizer references; ignored by Git and excluded from functions
tests/                  Service, API, integrity and example-contract tests
```

The starter event is registered in `events/synthetic/definition.js`; its dataset contract is in
`modules/datasets/synthetic-datasets.js`. These are examples, not assumptions in the shared
services. Add a new event definition, dataset registration, and any evaluator/notebook plugins
needed for its task. Keep challenge-specific rules and schemas inside that event or its modules.

## Service APIs

| Route | Purpose |
| --- | --- |
| `GET /api/events` | List registered event definitions; `?id=<event>` returns one |
| `POST /api/room` | Create/join/read/start/close rooms and manage configured stage unlocks |
| `POST /api/dataset` | Return a dataset manifest or download a hash-verified public file |
| `POST /api/resources` | Reserve configured event resources atomically and idempotently |
| `POST /api/notebooks` | Generate a registered notebook and sign its event/configuration manifest |
| `POST /api/submissions` | Validate artifact metadata against a stage contract and persist the record |
| `POST /api/evaluation` | Authenticated internal evaluator dispatch using private references |
| `GET` / `POST /api/scores` | Read or persist stage score records |
| `GET /api/health` | Availability probe |

`/api/submissions` currently records and validates artifact metadata; it does not transfer or
persist artifact bytes. Do not treat a successful metadata registration as proof that an artifact
was uploaded or executed.

## Dataset and evaluator setup

1. Put public files under `data/public/<dataset-id>/<version>/` and register each file with its
   SHA-256, schema, dataset ID and immutable version.
2. Keep organizer references under `data/private/<dataset-id>/<version>/` locally. In production,
   provision private Vercel Blob storage and configure its server-side credentials.
3. Configure `COMPETITION_EVALUATION_SECRET` for server-to-server evaluation and
   `COMPETITION_SIGNING_SECRET` for notebook manifests. Never expose either secret to browser code.
4. Register the evaluator ID and artifact/reference formats with the dataset. Built-in
   `classification-macro-f1` is one evaluator plugin; other task types can register their own
   synchronous or asynchronous evaluator.
5. Add a new dataset version rather than overwriting files used by existing rooms. Room creation
   pins the event's declared dataset version.

Private references are returned only to the server-side evaluator, are checked against their
registered hash and size limit, and are not listed in public dataset manifests. Vercel functions
include public dataset files and exclude `data/private/`.

## Local tabular runner

The optional `modules/evaluation/local_ml_pipeline.py` is configured with dataset paths and column
names; it has no built-in competition schema:

```json
{
  "train_path": "data/public/example/1.0.0/train.csv",
  "test_path": "data/public/example/1.0.0/test.csv",
  "target_column": "target",
  "id_column": "record_id",
  "task": "classification",
  "model": "random_forest",
  "metric": "f1_macro",
  "folds": 5,
  "output_path": "predictions.csv"
}
```

Install optional dependencies and run it with:

```bash
python -m pip install -r requirements-local.txt
python -m modules.evaluation.local_ml_pipeline --config path/to/config.json
```

This runner is a local tabular ML utility only. DL, RAG and other task types should use an
event-provided external notebook and evaluator plugin; the platform does not host their workloads.

## Validation

```bash
npm test
python -m unittest discover -s tests -p "test_*.py" -v
npm run build
```

Tests exercise version-pinned public downloads, private-reference evaluation, arbitrary schemas,
custom evaluator dispatch, event-driven room/stage behavior, resource reservations, notebook
generation and metadata submission contracts.
