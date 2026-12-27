# RAGtron Operations & Incident Recovery Runbook

## Routine Checks
- Health endpoint: `GET /api/health` (`{"ok":true}`)
- Active grader containers: `docker ps --filter name=ragtron-`
- Disk space: maintain `>= 500 MiB` free (preflight checks automatically)
- Periodic backups: run `node scripts/backup-db.mjs backup <path>` before starting each round.

## Incident Playbook

| Incident | Diagnosis | Recovery Action |
| --- | --- | --- |
| **Server crashed mid-round** | Restart `npm run dev` | R1/R3/R4 workers automatically reset interrupted `grading` rows to `queued`; R2 scheduler recovers expired leases |
| **Orphaned grader containers** | `docker ps -a --filter name=ragtron-` | Confirm no active job holds the lease, then `docker rm -f <container>` |
| **R2 job permanently blocked (`ARCHIVE_*`)** | Check host R2 board | Repair underlying artifact/storage issue, then issue explicit admin requeue (never auto-loops) |
| **Docker daemon unavailable** | `docker version` fails | Restart Docker Desktop; R2/R3/R4 grading resumes once daemon returns |
| **Participant lost browser token** | Team receives `409 already joined` | Host clicks **Issue recovery** on `/host.html`, gives one-time 10-minute recovery token privately |
| **Database corruption** | `node scripts/backup-db.mjs verify <db>` fails | Stop server, move corrupt DB aside, restore latest verified backup via `backup-db.mjs restore` |
| **Disk full** | Low free space | Prune old backups/unused images (`docker image prune`), never delete live `data/private/` or active artifacts |
| **Failed publication** | Host button disabled or `409` | Wait for `queued`/`grading` jobs to reach terminal status (`ready`), then click **Publish** |

## Sensitive Logging Policy
Never log `teamToken`, `hostToken`, `recoveryToken`, signing secrets, hidden test contents, or raw participant archive contents. Log only `room_pin`, `player_name`, `submissionId`, round, status transition, failure code, and duration.
