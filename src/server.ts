import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCorrelationId } from "./core/index.js";
import { InMemoryAuditLogger, type PolicyDecisionLog } from "./governance/index.js";
import { mockSprintSignals } from "./mock-data.js";
import { createWorkloadToolbox } from "./tools.js";
import type { AutomationPolicy, RebalancePlan, WorkloadSignals } from "./types.js";
import { runWorkloadOptimization } from "./workload-agent.js";

const DEFAULT_PORT = Number(process.env.PORT ?? 3100);

function renderHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Team Workload Optimization Agent</title>
  <style>
    :root {
      --bg: #0b1020;
      --panel: #131a2e;
      --panel-2: #19223b;
      --border: #283557;
      --text: #e6ecf8;
      --muted: #98a6c4;
      --accent: #5b8cff;
      --accent-hover: #4778f0;
      --ok: #22c55e;
      --warn: #f59e0b;
      --danger: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container { max-width: 1180px; margin: 0 auto; padding: 24px; }
    header {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
      gap: 16px; margin-bottom: 24px; border-bottom: 1px solid var(--border); padding-bottom: 16px;
    }
    h1 { margin: 0; font-size: 1.5rem; }
    .subtitle { color: var(--muted); font-size: 0.9rem; margin-top: 4px; }
    .badge {
      display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px;
      font-size: 0.75rem; font-weight: 600; background: var(--panel-2); border: 1px solid var(--border);
    }
    .badge.overloaded { color: #fecaca; background: rgba(239,68,68,0.16); border-color: rgba(239,68,68,0.4); }
    .badge.balanced { color: #bbf7d0; background: rgba(34,197,94,0.14); border-color: rgba(34,197,94,0.35); }
    .badge.underutilized { color: #fde68a; background: rgba(245,158,11,0.14); border-color: rgba(245,158,11,0.35); }
    .badge.applied { color: #bbf7d0; background: rgba(34,197,94,0.18); border-color: rgba(34,197,94,0.45); }
    .grid-kpi {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 14px; margin-bottom: 20px;
    }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px;
    }
    .kpi-label { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-value { font-size: 1.5rem; font-weight: 700; margin-top: 4px; }
    .controls {
      display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; margin-bottom: 20px;
    }
    .field { display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 220px; }
    .field.small { flex: 0 0 150px; min-width: 140px; }
    label { font-size: 0.8rem; color: var(--muted); font-weight: 600; }
    input[type="text"], select {
      background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 9px 12px; font-size: 0.9rem;
    }
    button {
      background: var(--accent); color: white; border: none; border-radius: 8px;
      padding: 10px 16px; font-size: 0.88rem; font-weight: 600; cursor: pointer;
    }
    button:hover { background: var(--accent-hover); }
    button.secondary { background: var(--panel-2); border: 1px solid var(--border); color: var(--text); }
    button.secondary:hover { border-color: var(--accent); }
    button.approve { background: #16a34a; padding: 7px 12px; font-size: 0.82rem; }
    button.approve:hover { background: #15803d; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-size: 0.78rem; text-transform: uppercase; }
    .bar-wrap { width: 110px; height: 8px; background: var(--panel-2); border-radius: 999px; overflow: hidden; display: inline-block; vertical-align: middle; margin-right: 8px; }
    .bar-fill { height: 100%; border-radius: 999px; }
    .section-title { margin: 0 0 12px 0; font-size: 1.05rem; }
    .rec-list { display: flex; flex-direction: column; gap: 12px; }
    .rec-item {
      background: var(--panel-2); border: 1px solid var(--border); border-radius: 10px; padding: 14px;
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px;
    }
    .rec-main { flex: 1; min-width: 280px; }
    .rec-meta { color: var(--muted); font-size: 0.84rem; margin-top: 4px; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 20px; }
    @media (max-width: 860px) { .two-col { grid-template-columns: 1fr; } }
    pre {
      margin: 0; font-size: 0.78rem; color: var(--muted); background: var(--panel-2);
      padding: 12px; border-radius: 8px; max-height: 220px; overflow: auto;
    }
    .banner {
      background: rgba(91,140,255,0.12); border: 1px solid rgba(91,140,255,0.35);
      border-radius: 10px; padding: 12px 16px; margin-bottom: 20px; font-size: 0.92rem;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>Team Workload Optimization Agent</h1>
        <div class="subtitle" id="team-subtitle">Loading sprint snapshot...</div>
      </div>
      <div style="display:flex; gap:8px; align-items:center;">
        <span class="badge" id="plan-badge">Plan: -</span>
        <button class="secondary" id="reset-btn" type="button">Reset Demo Data</button>
      </div>
    </header>

    <section class="card controls">
      <div class="field">
        <label for="query-input">Manager Query</label>
        <input id="query-input" type="text" value="Who is overloaded this sprint and what safe reassignments do you recommend?" />
      </div>
      <div class="field small">
        <label for="role-select">Actor Role (RBAC)</label>
        <select id="role-select">
          <option value="em" selected>EM (Manager)</option>
          <option value="tpm">TPM</option>
          <option value="admin">Admin</option>
          <option value="ic">IC (Read-only)</option>
        </select>
      </div>
      <button id="analyze-btn" type="button">Run Agent Analysis</button>
    </section>

    <div class="banner" id="narrative-box">Analyzing team signals...</div>

    <section class="grid-kpi">
      <div class="card">
        <div class="kpi-label">Mean Utilization</div>
        <div class="kpi-value" id="kpi-mean">-</div>
      </div>
      <div class="card">
        <div class="kpi-label">Outlier CV (Before → Projected)</div>
        <div class="kpi-value" id="kpi-cv">-</div>
      </div>
      <div class="card">
        <div class="kpi-label">Overloaded Members</div>
        <div class="kpi-value" id="kpi-overloaded">-</div>
      </div>
      <div class="card">
        <div class="kpi-label">Audit / Policy Events</div>
        <div class="kpi-value" id="kpi-audit">-</div>
      </div>
    </section>

    <section class="card" style="margin-bottom:20px;">
      <h2 class="section-title">Team Workload Snapshot (Live State)</h2>
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Member</th>
              <th>Level</th>
              <th>WIP / Limit</th>
              <th>Story Pts</th>
              <th>Reviews</th>
              <th>Incidents</th>
              <th>Eff. Cap</th>
              <th>Utilization</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody id="members-tbody"></tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 class="section-title">Rebalancing Recommendations (Human-in-the-Loop)</h2>
      <div class="rec-list" id="rec-list"></div>
    </section>

    <section class="two-col">
      <div class="card">
        <h2 class="section-title">Audit Log</h2>
        <pre id="audit-log">[]</pre>
      </div>
      <div class="card">
        <h2 class="section-title">Policy Decisions</h2>
        <pre id="policy-log">[]</pre>
      </div>
    </section>
  </div>

  <script>
    const els = {
      subtitle: document.getElementById("team-subtitle"),
      planBadge: document.getElementById("plan-badge"),
      narrative: document.getElementById("narrative-box"),
      kpiMean: document.getElementById("kpi-mean"),
      kpiCv: document.getElementById("kpi-cv"),
      kpiOverloaded: document.getElementById("kpi-overloaded"),
      kpiAudit: document.getElementById("kpi-audit"),
      tbody: document.getElementById("members-tbody"),
      recList: document.getElementById("rec-list"),
      auditLog: document.getElementById("audit-log"),
      policyLog: document.getElementById("policy-log"),
      queryInput: document.getElementById("query-input"),
      roleSelect: document.getElementById("role-select"),
      analyzeBtn: document.getElementById("analyze-btn"),
      resetBtn: document.getElementById("reset-btn"),
    };

    function utilColor(u) {
      if (u >= 1.05) return "#ef4444";
      if (u <= 0.7) return "#f59e0b";
      return "#22c55e";
    }

    function render(data) {
      const { plan, auditEvents, policyEntries } = data;
      const base = plan.baselineSnapshot;
      const proj = plan.projectedSnapshot;

      els.subtitle.textContent = base.teamId + " · " + base.sprintId;
      els.planBadge.textContent = "Plan: " + plan.planId;
      els.narrative.textContent = plan.narrative;
      els.kpiMean.textContent = base.meanUtilization + "x → " + proj.meanUtilization + "x";
      els.kpiCv.textContent = base.coefficientOfVariation + " → " + proj.coefficientOfVariation;
      els.kpiOverloaded.textContent = base.overloadedMemberIds.length + " → " + proj.overloadedMemberIds.length;
      els.kpiAudit.textContent = auditEvents.length + " / " + policyEntries.length;

      els.tbody.innerHTML = "";
      for (const m of base.memberMetrics) {
        const flags = [];
        if (m.isPrimaryOnCall) flags.push("on-call");
        if (m.ptoDays > 0) flags.push(m.ptoDays + "d PTO");
        const pct = Math.min(100, Math.round(m.utilizationRatio * 50));
        const tr = document.createElement("tr");
        tr.innerHTML =
          "<td><strong>" + m.name + "</strong>" + (flags.length ? " <span class='badge'>" + flags.join(", ") + "</span>" : "") + "</td>" +
          "<td>" + m.level + "</td>" +
          "<td>" + m.wipCount + "/" + m.wipLimit + "</td>" +
          "<td>" + m.assignedStoryPoints + "</td>" +
          "<td>" + m.reviewLoadPoints + "</td>" +
          "<td>" + m.incidentLoadPoints + "</td>" +
          "<td>" + m.effectiveCapacityPoints + "</td>" +
          "<td><span class='bar-wrap'><span class='bar-fill' style='width:" + pct + "%;background:" + utilColor(m.utilizationRatio) + "'></span></span>" + m.utilizationRatio + "x</td>" +
          "<td><span class='badge " + m.status + "'>" + m.status + "</span></td>";
        els.tbody.appendChild(tr);
      }

      els.recList.innerHTML = "";
      if (plan.recommendations.length === 0) {
        els.recList.innerHTML = "<div class='rec-meta'>Team workload is balanced. No moves recommended.</div>";
      } else {
        for (const rec of plan.recommendations) {
          const item = document.createElement("div");
          item.className = "rec-item";
          const target = rec.toMemberId ? " → <code>" + rec.toMemberId + "</code>" : "";
          const canApprove = rec.actionType === "reassign" && rec.toMemberId && !rec.applied;
          item.innerHTML =
            "<div class='rec-main'>" +
              "<div><strong>[" + rec.actionType + "] " + rec.issueId + "</strong> — " + rec.issueTitle + "</div>" +
              "<div class='rec-meta'><code>" + rec.fromMemberId + "</code>" + target + " · confidence: <strong>" + rec.confidence + "</strong> · policy: <strong>" + rec.policyOutcome + "</strong></div>" +
              "<div class='rec-meta'>" + rec.rationale + " (source util " + rec.evidence.fromUtilizationBefore + "x → " + rec.evidence.fromUtilizationAfter + "x, CV delta " + rec.evidence.projectedCvDelta + ")</div>" +
            "</div>";
          const actionWrap = document.createElement("div");
          if (rec.applied) {
            actionWrap.innerHTML = "<span class='badge applied'>Applied</span>";
          } else if (canApprove) {
            const btn = document.createElement("button");
            btn.className = "approve";
            btn.textContent = "Approve & Apply";
            btn.onclick = () => approveMove(rec.issueId, rec.toMemberId);
            actionWrap.appendChild(btn);
          } else {
            actionWrap.innerHTML = "<span class='badge'>" + rec.policyOutcome + "</span>";
          }
          item.appendChild(actionWrap);
          els.recList.appendChild(item);
        }
      }

      els.auditLog.textContent = JSON.stringify(auditEvents, null, 2);
      els.policyLog.textContent = JSON.stringify(policyEntries, null, 2);
    }

    async function fetchPlan(method = "GET", body = null) {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {
          query: els.queryInput.value,
          actorRole: els.roleSelect.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || "Request failed");
        return;
      }
      render(data);
    }

    async function approveMove(issueId, toMemberId) {
      const res = await fetch("/api/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          issueId,
          toMemberId,
          actorRole: els.roleSelect.value,
          query: els.queryInput.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || "Approval denied");
        return;
      }
      render(data);
    }

    els.analyzeBtn.onclick = () => fetchPlan("POST");
    els.resetBtn.onclick = async () => {
      const res = await fetch("/api/reset", { method: "POST" });
      render(await res.json());
    };

    fetchPlan("POST");
  </script>
</body>
</html>`;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

export function createWorkloadServer() {
  let liveSignals: WorkloadSignals = mockSprintSignals();
  const auditHistory = new InMemoryAuditLogger();
  const policyHistory: PolicyDecisionLog = { entries: [] };
  let lastPlan: RebalancePlan | null = null;

  async function analyze(
    query?: string,
    actorRole: AutomationPolicy["actorRole"] = "em",
  ) {
    const result = await runWorkloadOptimization(liveSignals, {
      query,
      policy: {
        actorRole,
        autoReassignEnabled: false,
      },
    });
    for (const evt of result.audit.events) {
      auditHistory.log(evt);
    }
    policyHistory.entries.push(...result.policyLog.entries);
    lastPlan = result.plan;
    return {
      plan: result.plan,
      auditEvents: auditHistory.events,
      policyEntries: policyHistory.entries,
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(renderHtml());
        return;
      }

      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, teamId: liveSignals.teamId });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/analyze") {
        const body = await readJsonBody(req);
        const query =
          typeof body.query === "string" ? body.query : undefined;
        const actorRole =
          typeof body.actorRole === "string"
            ? (body.actorRole as AutomationPolicy["actorRole"])
            : "em";
        const payload = await analyze(query, actorRole);
        sendJson(res, 200, payload);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/approve") {
        const body = await readJsonBody(req);
        const issueId = String(body.issueId ?? "");
        const toMemberId = String(body.toMemberId ?? "");
        const actorRole =
          typeof body.actorRole === "string"
            ? (body.actorRole as AutomationPolicy["actorRole"])
            : "em";
        const query = typeof body.query === "string" ? body.query : undefined;

        const toolbox = createWorkloadToolbox(liveSignals);
        const runId = `approve-${createCorrelationId().slice(0, 8)}`;
        const decision = toolbox.applyReassignment(
          issueId,
          toMemberId,
          {
            actorRole,
            autoReassignEnabled: true,
            maxAutoMovesPerRun: 1,
            allowAutoMoveForPriorities: ["P0", "P1", "P2", "P3"],
            maxTargetUtilizationAfterMove: 1.0,
          },
          runId,
          auditHistory,
          policyHistory,
        );

        if (!decision.applied) {
          sendJson(res, 403, { error: decision.reason });
          return;
        }

        liveSignals = {
          ...liveSignals,
          issues: liveSignals.issues.map((issue) =>
            issue.id === issueId ? { ...issue, assigneeId: toMemberId } : issue,
          ),
        };

        const payload = await analyze(query, actorRole);
        sendJson(res, 200, payload);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/reset") {
        liveSignals = mockSprintSignals();
        auditHistory.events.length = 0;
        policyHistory.entries.length = 0;
        const payload = await analyze();
        sendJson(res, 200, payload);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/plan" && lastPlan) {
        sendJson(res, 200, {
          plan: lastPlan,
          auditEvents: auditHistory.events,
          policyEntries: policyHistory.entries,
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  });

  return server;
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const selfPath = path.resolve(fileURLToPath(import.meta.url));
if (entryPath !== "" && entryPath === selfPath) {
  const server = createWorkloadServer();
  server.listen(DEFAULT_PORT, "127.0.0.1", () => {
    process.stdout.write(
      `Team Workload Optimization Agent UI running at http://localhost:${DEFAULT_PORT}\n`,
    );
  });
}
