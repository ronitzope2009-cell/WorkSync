# WorkSync — Team Workload Optimization Agent

TypeScript engineering management agent that reads normalized sprint signals (assigned issues, PR review load, on-call rotations, PTO calendars), runs constraint-checked what-if reassignment simulations, and proposes policy-gated rebalancing plans via CLI or a local web dashboard.

## Features
- **Normalized Workload Metrics (`src/metrics-builder.ts`)**: Accounts for story points, PR review load (with staleness multiplier), primary on-call capacity reserve, incident load, and PTO availability to compute utilization ratios and team outlier CV.
- **What-If Reassignment Tools (`src/tools.ts`)**: Zod-validated `query_workload_snapshot` and `simulate_reassignment` tools enforce WIP limits, PTO availability, on-call protection, skill matching, and utilization spread reduction.
- **Governance & Human-in-the-Loop (`src/workload-agent.ts`)**: Enforces RBAC, bounded automation policies, PII redaction, input/output guardrails (preventing hallucinated issue IDs), and structured audit/policy decision logging. Runs deterministically with zero API keys, or optionally uses `OPENAI_API_KEY` for LLM narrative summarization.
- **Web Dashboard & CLI (`src/server.ts`, `src/index.ts`)**: Interactive local dashboard (`http://localhost:3100`) for inspecting team health, running manager queries, and approving recommendations.

## Quick Start
```bash
npm install
npm run typecheck
npm test
npm start        # Run CLI rebalance report
npm run serve    # Start local web dashboard at http://localhost:3100
```
