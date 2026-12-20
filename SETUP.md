# SITRA · Winter wedding seating & disruption orchestration

Seats hundreds of wedding guests without breaking hard rules (households together, feuding relatives apart, wheelchair access), keeps cold-sensitive guests near heaters and away from the door, and re-plans live disruptions (heater trips, cancellations, closed tables, walk-ins) while moving as few people as possible. Every change waits for organizer approval.

## Run

```bash
# backend (FastAPI + OR-Tools CP-SAT)
cd backend
python -m venv .venv && .venv\Scripts\activate   # Windows
pip install -r requirements.txt
uvicorn main:app --reload --port 8000

# frontend (React + TypeScript + Vite)
cd frontend
npm install
npm run dev            # browser solver by default
# set VITE_API_URL=http://localhost:8000 to solve on the backend
```

## Structure
- `frontend/` React + TS: 2D seating plan with heat/draught map, Three.js 3D preview, disruption panel, agent pipeline, approval flow, catering, audit trail
- `frontend/src/lib/solver.ts` browser solver (mirrors the backend objective)
- `backend/solver.py` CP-SAT model: hard constraints + weighted warmth / stage / social / minimum-disruption objective
- `backend/main.py` API (also the Lambda handler via Mangum): `GET /api/v1/health`, `POST /api/v1/solve`, `POST /api/v1/validate`, `POST /api/v1/rules/interpret`, `POST/GET /api/v1/records`
- `backend/rules.py` Bedrock rule interpreter with name resolution and clarification
- `backend/store.py` DynamoDB plan history (in-memory when run locally)
- `deploy/` AWS deploy and teardown scripts

## Deploy on AWS (ap-south-1)
1. Run `aws-setup.ps1` once (AWS CLI + `aws login` as profile `blackhaze`).
2. Run `powershell -ExecutionPolicy Bypass -File deploy\deploy-aws.ps1`.

It creates or updates:
- **S3**: deployment artifacts
- **DynamoDB** `sitra-plans`: approved plan versions and audit records
- **IAM** role for the function
- **Lambda** `sitra-api`: FastAPI + OR-Tools CP-SAT, public Function URL
- **Bedrock** (Converse API): plain-language rule interpretation, with a pattern-parser fallback
- **Amplify Hosting**: the React app, with `config.json` pointing at the Lambda URL

It prints the app URL at the end. Re-run to redeploy; `deploy\destroy-aws.ps1` removes everything.
The two zips in `deploy/` are build outputs (gitignored). Rebuild the front end with `npm run build` in `frontend/`.

## Deploy (Vercel, front end only)
Root directory `frontend`, framework preset Vite. Without a backend the app solves in the browser.
