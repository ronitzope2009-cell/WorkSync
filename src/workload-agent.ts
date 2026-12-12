import {
  createCorrelationId,
  createStructuredLogger,
  retryWithBackoff,
  runWorkflow,
} from "./core/index.js";
import {
  InMemoryAuditLogger,
  redactPII,
  recordPolicyDecision,
  runInputGuardrails,
  runOutputGuardrails,
  type PolicyDecisionLog,
} from "./governance/index.js";
import { createWorkloadToolbox } from "./tools.js";
import {
  AutomationPolicySchema,
  type AutomationPolicy,
  type Issue,
  type RebalancePlan,
  type RebalanceRecommendation,
  type TeamWorkloadSnapshot,
  type WorkloadSignals,
} from "./types.js";

export interface RunOptimizationOptions {
  query?: string;
  policy?: Partial<AutomationPolicy>;
  sink?: (line: string) => void;
}

const PRIORITY_MOVE_ORDER: Record<Issue["priority"], number> = {
  P3: 0,
  P2: 1,
  P1: 2,
  P0: 3,
};

const STATE_MOVE_ORDER: Record<Issue["state"], number> = {
  todo: 0,
  in_progress: 1,
  in_review: 2,
};

function findKnownIssueIdsGuardrail(validIssueIds: Set<string>) {
  return (output: string) => {
    const matches = output.match(/\b[A-Z]{2,10}-\d+\b/g) ?? [];
    for (const id of matches) {
      if (!validIssueIds.has(id)) {
        return {
          ok: false as const,
          code: "HALLUCINATED_ISSUE_ID",
          reason: `Output referenced unknown issue ID: ${id}`,
        };
      }
    }
    return { ok: true as const };
  };
}

async function maybeGenerateLlmNarrative(
  planSummary: string,
  validIssueIds: Set<string>,
): Promise<string | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const model = process.env.OPENAI_MODEL ?? "gpt-4o-mini";
  const outcome = await retryWithBackoff(
    async () => {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: [
            {
              role: "system",
              content:
                "You are an engineering management assistant. Summarize the provided workload rebalance plan concisely. Only cite issue IDs explicitly present in the input.",
            },
            { role: "user", content: planSummary },
          ],
        }),
      });
      if (!res.ok) {
        throw new Error(`OpenAI API error: ${res.status}`);
      }
      return (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
    },
    { maxAttempts: 2, initialDelayMs: 200 },
  );

  if (!outcome.ok) {
    throw outcome.error instanceof Error
      ? outcome.error
      : new Error(String(outcome.error));
  }
  const response = outcome.value;

  const text = response.choices?.[0]?.message?.content?.trim();
  if (!text) return null;

  const check = await runOutputGuardrails(text, [
    findKnownIssueIdsGuardrail(validIssueIds),
  ]);
  return check.ok ? text : null;
}

function buildDeterministicNarrative(
  baseline: TeamWorkloadSnapshot,
  projected: TeamWorkloadSnapshot,
  recommendations: RebalanceRecommendation[],
): string {
  if (recommendations.length === 0) {
    return `Team ${baseline.teamId} is balanced for ${baseline.sprintId} (mean utilization ${baseline.meanUtilization}, CV ${baseline.coefficientOfVariation}). No rebalancing moves needed.`;
  }

  const overloadedNames = baseline.memberMetrics
    .filter((m) => baseline.overloadedMemberIds.includes(m.memberId))
    .map((m) => `${m.name} (${m.utilizationRatio}x)`)
    .join(", ");

  const moveCount = recommendations.filter(
    (r) => r.actionType === "reassign",
  ).length;
  const scopeCuts = recommendations.filter(
    (r) => r.actionType === "scope_cut",
  ).length;

  return [
    `Overload detected for ${overloadedNames || "team members"} in ${baseline.sprintId}.`,
    `Proposed ${recommendations.length} action(s) (${moveCount} reassignment(s), ${scopeCuts} scope cut(s)) reducing team utilization CV from ${baseline.coefficientOfVariation} to ${projected.coefficientOfVariation}.`,
    recommendations.some((r) => r.applied)
      ? "Bounded automation policy applied eligible low-risk move(s); remaining items await manager approval."
      : "No silent ticket edits were performed; all recommendations await manager review.",
  ].join(" ");
}

export async function runWorkloadOptimization(
  signals: WorkloadSignals,
  options: RunOptimizationOptions = {},
): Promise<{
  plan: RebalancePlan;
  audit: InMemoryAuditLogger;
  policyLog: PolicyDecisionLog;
}> {
  const query = options.query ?? "Who is overloaded and how should we rebalance this sprint?";
  const policy = AutomationPolicySchema.parse({
    actorRole: "em",
    autoReassignEnabled: false,
    ...options.policy,
  });

  const correlationId = createCorrelationId();
  const runId = `run-${correlationId.slice(0, 8)}`;
  const log = createStructuredLogger({
    correlationId,
    runId,
    sink: options.sink ?? (() => {}),
  });

  const audit = new InMemoryAuditLogger();
  const policyLog: PolicyDecisionLog = { entries: [] };

  const redactedQuery = redactPII(query);
  const inputGuard = await runInputGuardrails(redactedQuery, [
    (txt) =>
      txt.trim().length === 0
        ? { ok: false, code: "EMPTY_QUERY", reason: "Query cannot be empty" }
        : txt.length > 2000
          ? { ok: false, code: "QUERY_TOO_LONG", reason: "Query exceeds 2000 chars" }
          : { ok: true },
  ]);
  if (!inputGuard.ok) {
    throw new Error(`Input guardrail blocked query: ${inputGuard.reason}`);
  }

  const toolbox = createWorkloadToolbox(signals);
  const validIssueIds = new Set(signals.issues.map((i) => i.id));

  let baselineSnapshot!: TeamWorkloadSnapshot;
  const recommendations: RebalanceRecommendation[] = [];

  const workflowResult = await runWorkflow(
    [
      {
        id: "read_signals",
        execute: async () => {
          const outcome = await retryWithBackoff(
            () =>
              toolbox.querySnapshot({
                teamId: signals.teamId,
                sprintId: signals.sprintId,
              }),
            { maxAttempts: 2, initialDelayMs: 50 },
          );
          if (!outcome.ok) {
            throw outcome.error instanceof Error
              ? outcome.error
              : new Error(String(outcome.error));
          }
          const summary = outcome.value;
          baselineSnapshot = toolbox.getSnapshot();
          audit.log({
            runId,
            actor: `role:${policy.actorRole}`,
            action: "workload.snapshot.read",
            resource: `team:${signals.teamId}/${signals.sprintId}`,
            metadata: {
              query: redactedQuery,
              overloadedCount: summary.overloadedMemberIds.length,
            },
          });
          log.info("workload.snapshot.loaded", {
            meanUtilization: summary.meanUtilization,
            cv: summary.coefficientOfVariation,
          });
          return summary;
        },
      },
      {
        id: "simulate_rebalance",
        execute: async () => {
          const assignedInRun = new Set<string>();
          let autoMovesApplied = 0;
          // Separate working copy so sequential recommendations accumulate
          // without mutating live tracker state when auto-reassign is off.
          let planningSignals: WorkloadSignals = structuredClone(signals);
          let planningToolbox = createWorkloadToolbox(planningSignals);

          for (const overloadedId of baselineSnapshot.overloadedMemberIds) {
            const candidateIssues = signals.issues
              .filter((i) => i.assigneeId === overloadedId)
              .sort(
                (a, b) =>
                  PRIORITY_MOVE_ORDER[a.priority] -
                    PRIORITY_MOVE_ORDER[b.priority] ||
                  STATE_MOVE_ORDER[a.state] - STATE_MOVE_ORDER[b.state],
              );

            for (const issue of candidateIssues) {
              const currentSnap = planningToolbox.getSnapshot();
              const sourceMetrics = currentSnap.memberMetrics.find(
                (m) => m.memberId === overloadedId,
              )!;
              if (sourceMetrics.status !== "overloaded") break;
              if (issue.priority === "P0") continue;

              const candidateTargets = currentSnap.memberMetrics
                .filter(
                  (m) =>
                    m.memberId !== overloadedId &&
                    !m.isPrimaryOnCall &&
                    m.effectiveCapacityPoints > 0 &&
                    m.utilizationRatio < 0.9,
                )
                .sort((a, b) => a.utilizationRatio - b.utilizationRatio);

              let bestSim: Awaited<
                ReturnType<typeof toolbox.simulateReassignment>
              > | null = null;

              for (const target of candidateTargets) {
                if (assignedInRun.has(issue.id)) continue;
                const sim = await planningToolbox.simulateReassignment({
                  issueId: issue.id,
                  toMemberId: target.memberId,
                });
                if (!sim.feasible) continue;
                if (sim.toUtilizationAfter > policy.maxTargetUtilizationAfterMove) {
                  continue;
                }
                const betterSkillMatch =
                  bestSim !== null &&
                  sim.matchedSkills.length > bestSim.matchedSkills.length;
                const sameSkillBetterCv =
                  bestSim !== null &&
                  sim.matchedSkills.length === bestSim.matchedSkills.length &&
                  sim.cvDelta < bestSim.cvDelta;
                if (!bestSim || betterSkillMatch || sameSkillBetterCv) {
                  bestSim = sim;
                }
              }

              if (bestSim) {
                assignedInRun.add(issue.id);
                planningSignals = {
                  ...planningSignals,
                  issues: planningSignals.issues.map((item) =>
                    item.id === issue.id
                      ? { ...item, assigneeId: bestSim.toMemberId }
                      : item,
                  ),
                };
                planningToolbox = createWorkloadToolbox(planningSignals);

                const canAutoMove =
                  policy.autoReassignEnabled &&
                  autoMovesApplied < policy.maxAutoMovesPerRun;

                const effectivePolicy: AutomationPolicy = {
                  ...policy,
                  autoReassignEnabled: canAutoMove,
                };

                const decision = toolbox.applyReassignment(
                  issue.id,
                  bestSim.toMemberId,
                  effectivePolicy,
                  runId,
                  audit,
                  policyLog,
                );
                if (decision.applied) {
                  autoMovesApplied += 1;
                }

                recommendations.push({
                  id: `rec-${recommendations.length + 1}`,
                  actionType: "reassign",
                  issueId: issue.id,
                  issueTitle: issue.title,
                  fromMemberId: bestSim.fromMemberId,
                  toMemberId: bestSim.toMemberId,
                  rationale: `Moves ${issue.storyPoints}pt (${issue.priority}, ${issue.state}) to teammate with matching skills (${bestSim.matchedSkills.join(", ")}) and spare capacity.`,
                  evidence: {
                    fromUtilizationBefore: bestSim.fromUtilizationBefore,
                    fromUtilizationAfter: bestSim.fromUtilizationAfter,
                    toUtilizationBefore: bestSim.toUtilizationBefore,
                    toUtilizationAfter: bestSim.toUtilizationAfter,
                    projectedCvDelta: bestSim.cvDelta,
                    matchedSkills: bestSim.matchedSkills,
                  },
                  confidence:
                    bestSim.matchedSkills.length >= issue.requiredSkills.length
                      ? "high"
                      : "medium",
                  policyOutcome: decision.outcome,
                  policyReason: decision.reason,
                  applied: decision.applied,
                });
              } else if (issue.priority === "P3") {
                recordPolicyDecision(policyLog, {
                  runId,
                  decision: "require_review",
                  reason: "requires_human_review",
                  detail: `Scope cut recommendation for ${issue.id}`,
                });
                recommendations.push({
                  id: `rec-${recommendations.length + 1}`,
                  actionType: "scope_cut",
                  issueId: issue.id,
                  issueTitle: issue.title,
                  fromMemberId: overloadedId,
                  rationale:
                    "No feasible reassignment target without breaching WIP or capacity; defer P3 stretch item to next sprint.",
                  evidence: {
                    fromUtilizationBefore: sourceMetrics.utilizationRatio,
                    fromUtilizationAfter: sourceMetrics.utilizationRatio,
                    projectedCvDelta: 0,
                    matchedSkills: [],
                  },
                  confidence: "medium",
                  policyOutcome: "require_review",
                  policyReason: "Scope cuts always require manager confirmation",
                  applied: false,
                });
              }
            }

            const postMember = planningToolbox
              .getSnapshot()
              .memberMetrics.find((m) => m.memberId === overloadedId)!;
            if (postMember.wipOverLimit) {
              const firstActive = signals.issues.find(
                (i) =>
                  i.assigneeId === overloadedId &&
                  (i.state === "in_progress" || i.state === "in_review"),
              );
              if (firstActive) {
                recordPolicyDecision(policyLog, {
                  runId,
                  decision: "require_review",
                  reason: "requires_human_review",
                  detail: `WIP limit advisory for ${overloadedId}`,
                });
                recommendations.push({
                  id: `rec-${recommendations.length + 1}`,
                  actionType: "wip_limit",
                  issueId: firstActive.id,
                  issueTitle: firstActive.title,
                  fromMemberId: overloadedId,
                  rationale: `${postMember.name} is at ${postMember.wipCount}/${postMember.wipLimit} active WIP while on-call; freeze new ticket starts until WIP drops below limit.`,
                  evidence: {
                    fromUtilizationBefore: postMember.utilizationRatio,
                    fromUtilizationAfter: postMember.utilizationRatio,
                    projectedCvDelta: 0,
                    matchedSkills: [],
                  },
                  confidence: "high",
                  policyOutcome: "require_review",
                  policyReason: "Advisory WIP guardrail",
                  applied: false,
                });
              }
            }
          }

          return recommendations;
        },
      },
    ],
    {
      trace: { correlationId, runId },
      variables: {},
    },
  );

  if (workflowResult.status === "failed") {
    throw new Error(
      `Workload workflow failed at ${workflowResult.failedStepId}: ${workflowResult.error}`,
    );
  }

  // Build projected snapshot reflecting all recommended reassignments (even unapplied ones).
  const proposedReassignments = new Map(
    recommendations
      .filter((r) => r.actionType === "reassign" && r.toMemberId)
      .map((r) => [r.issueId, r.toMemberId!]),
  );
  const projectedToolbox = createWorkloadToolbox({
    ...signals,
    issues: signals.issues.map((issue) => {
      const nextAssignee = proposedReassignments.get(issue.id);
      return nextAssignee ? { ...issue, assigneeId: nextAssignee } : issue;
    }),
  });
  const projectedSnapshot = projectedToolbox.getSnapshot();

  const fallbackNarrative = buildDeterministicNarrative(
    baselineSnapshot,
    projectedSnapshot,
    recommendations,
  );

  const llmNarrative = await maybeGenerateLlmNarrative(
    JSON.stringify({
      teamId: signals.teamId,
      sprintId: signals.sprintId,
      baselineCv: baselineSnapshot.coefficientOfVariation,
      projectedCv: projectedSnapshot.coefficientOfVariation,
      recommendations,
    }),
    validIssueIds,
  );

  const narrative = llmNarrative ?? fallbackNarrative;

  const outputGuard = await runOutputGuardrails(narrative, [
    findKnownIssueIdsGuardrail(validIssueIds),
  ]);
  if (!outputGuard.ok) {
    throw new Error(`Output guardrail failed: ${outputGuard.reason}`);
  }

  log.info("workload.rebalance.completed", {
    recommendationCount: recommendations.length,
    baselineCv: baselineSnapshot.coefficientOfVariation,
    projectedCv: projectedSnapshot.coefficientOfVariation,
  });

  return {
    plan: {
      planId: `plan-${runId}`,
      runId,
      teamId: signals.teamId,
      sprintId: signals.sprintId,
      query: redactedQuery,
      baselineSnapshot,
      projectedSnapshot,
      recommendations,
      narrative,
      auditEventCount: audit.events.length,
      policyDecisionCount: policyLog.entries.length,
    },
    audit,
    policyLog,
  };
}
