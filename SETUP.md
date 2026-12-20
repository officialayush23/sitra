# SITRA · Seating and live operations for every event

SITRA plans who sits where at weddings, conferences, corporate dinners, college fests and family functions, and keeps the plan working on the day. Organizers tell an AI agent what changed ("the heater near table 4 tripped", "Kulkarni parivar nahi aa raha", "keep Rajesh and Amit apart"). A constraint solver re-plans while moving as few people as possible, and nothing changes until a planner approves.

## What's in it

- **Events of any type**, each with its own team and roles:

  | Role | Can do |
  |---|---|
  | owner | everything, including the team |
  | planner | edits guests, rules and venue; approves plans |
  | coordinator | talks to the agent; checks guests in |
  | catering | sees meals per table only |
  | viewer | read-only |

- **Agent (LangGraph):** understand → resolve names → clarify / answer / apply → CP-SAT optimize → validate → explain. Language understanding uses Amazon Bedrock, then Sarvam AI, then a pattern parser, so it always works.
- **Solver (OR-Tools CP-SAT):**
  - Hard rules: households together, conflicts apart, wheelchair access, table capacity.
  - Soft rules: warmth near heaters, elders near the stage, friends together, fewest moves.
- **Workflow:** every change is a proposal that runs validate → wait for human approval → commit → announce (AWS Step Functions with a task-token callback).
- **Domain events:** guest cancelled, table closed, plan approved, checked in, and so on, go to Amazon EventBridge and are archived in CloudWatch Logs. They also appear in the Activity tab.
- **UI:** Agent chat (voice in and out), Hall (2D heat map, table cards, 3D), Guests (edit, CSV import), Rules, Venue (tables, heaters), Check-in, Catering (printable), Team, Activity, and plan versions. Frosted-glass theme, light and dark, phone layout.

## Run locally

```bash
# backend
cd backend
python -m venv .venv && .venv\Scripts\activate          # Windows
pip install -r requirements.txt
set SITRA_LOCAL_DB=sitra-db.json                          # optional: keep data between restarts
uvicorn main:app --reload --port 8000

# frontend
cd frontend
npm install
set VITE_API_URL=http://localhost:8000
npm run dev
```

- **Without Cognito configured,** sign-in is a demo sign-in: pick a name, or one of the sample team members to try each role.
- **Public demo (no sign-up):** "Try the live demo" on the sign-in page gives each browser a private sandbox with the sample winter wedding and full owner rights. A role switcher in the workspace header lets you try planner, coordinator, catering and viewer. Demo sandboxes can't see or join real events. Set `SITRA_ALLOW_DEMO=0` on the Lambda to turn it off.
- **Without `VITE_API_URL`,** the whole app runs in the browser (data in localStorage).
- **`backend/.env`** (gitignored) can hold `SARVAM_API_KEY` for the language fallback.

## Deploy on AWS (ap-south-1)

1. Run `aws-setup.ps1` once (AWS CLI, `aws login` as profile `blackhaze`).
2. Run `powershell -ExecutionPolicy Bypass -File deploy\deploy-aws.ps1`.

| Service | Use |
|---|---|
| Amazon Cognito | user pool and web client for sign-up and sign-in |
| AWS Lambda | FastAPI + LangGraph + OR-Tools; also runs the Step Functions tasks |
| Amazon DynamoDB | `sitra-plans`: events, members, state, plan versions, activity |
| AWS Step Functions | `sitra-plan-approval` (see `deploy/statemachine.asl.json`) |
| Amazon EventBridge | `sitra-bus` → CloudWatch Logs `/aws/events/sitra` |
| Amazon Bedrock | intent understanding (Amazon Nova Lite) |
| AWS Amplify Hosting | the React app, with `config.json` pointing at the API and Cognito |
| Amazon S3 / AWS IAM | deployment artifacts / least-privilege roles |

Re-run the script to redeploy. `deploy\destroy-aws.ps1` removes everything.
The zips in `deploy/` are build outputs (gitignored). To rebuild the front end, run `npm run build` in `frontend/`.

## API (all under `/api/v1`)

- `GET /health`, `GET /me`, `GET /roles`, `GET /agent/graph`
- `POST /events`; `GET`, `PATCH` and `DELETE /events/{id}`
- `PUT /events/{id}/state`, `POST /events/{id}/replan`
- `POST /events/{id}/agent`
- `POST /events/{id}/proposal/approve` and `/proposal/reject`
- `POST /events/{id}/checkin`, `GET /events/{id}/activity`
- `POST /events/{id}/members`, `DELETE /events/{id}/members/{email}`

Production requests need `Authorization: Bearer <Cognito ID token>`. Local development uses `X-Demo-User: email|Name`.
