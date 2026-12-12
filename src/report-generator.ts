import type { RebalancePlan } from "./types.js";

export function generateMarkdownPlan(plan: RebalancePlan): string {
  const lines: string[] = [
    `# Team Workload Rebalance Plan — ${plan.teamId} (${plan.sprintId})`,
    "",
    `- **Plan ID:** \`${plan.planId}\``,
    `- **Query:** ${plan.query}`,
    `- **Mean Utilization:** ${plan.baselineSnapshot.meanUtilization} -> ${plan.projectedSnapshot.meanUtilization}`,
    `- **Outlier CV (stdDev / mean):** ${plan.baselineSnapshot.coefficientOfVariation} -> ${plan.projectedSnapshot.coefficientOfVariation}`,
    `- **Audit Events:** ${plan.auditEventCount} | **Policy Decisions:** ${plan.policyDecisionCount}`,
    "",
    "## Summary",
    plan.narrative,
    "",
    "## Team Workload Snapshot (Baseline)",
    "| Member | Level | WIP / Limit | Story Pts | Review Pts | Incident Pts | Effective Cap | Utilization | Status |",
    "|---|---|---:|---:|---:|---:|---:|---:|---|",
  ];

  for (const m of plan.baselineSnapshot.memberMetrics) {
    const flags = [
      m.isPrimaryOnCall ? "on-call" : "",
      m.ptoDays > 0 ? `${m.ptoDays}d PTO` : "",
    ]
      .filter(Boolean)
      .join(", ");
    const nameCol = flags ? `${m.name} (${flags})` : m.name;
    lines.push(
      `| ${nameCol} | ${m.level} | ${m.wipCount}/${m.wipLimit} | ${m.assignedStoryPoints} | ${m.reviewLoadPoints} | ${m.incidentLoadPoints} | ${m.effectiveCapacityPoints} | ${m.utilizationRatio}x | ${m.status} |`,
    );
  }

  lines.push("", "## Recommendations");
  if (plan.recommendations.length === 0) {
    lines.push("No rebalancing actions recommended.");
  } else {
    for (const rec of plan.recommendations) {
      const target = rec.toMemberId ? ` -> \`${rec.toMemberId}\`` : "";
      lines.push(
        `- **[${rec.actionType}] \`${rec.issueId}\`** (${rec.issueTitle}): \`${rec.fromMemberId}\`${target} | confidence=${rec.confidence} | policy=${rec.policyOutcome} (applied=${rec.applied})`,
      );
      lines.push(`  - Rationale: ${rec.rationale}`);
      lines.push(
        `  - Evidence: source util ${rec.evidence.fromUtilizationBefore}x -> ${rec.evidence.fromUtilizationAfter}x, CV delta ${rec.evidence.projectedCvDelta}`,
      );
    }
  }

  return lines.join("\n");
}

export function generateJsonPlan(plan: RebalancePlan): string {
  return JSON.stringify(plan, null, 2);
}
