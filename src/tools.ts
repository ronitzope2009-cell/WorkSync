import type { ToolDefinition, ToolExecutor } from "./core/index.js";
import {
  recordPolicyDecision,
  type AuditLogger,
  type PolicyDecisionLog,
} from "./governance/index.js";
import { z } from "zod";
import { buildTeamWorkloadSnapshot } from "./metrics-builder.js";
import type {
  AutomationPolicy,
  TeamWorkloadSnapshot,
  WorkloadSignals,
} from "./types.js";

export const QuerySnapshotInputSchema = z.object({
  teamId: z.string().min(1),
  sprintId: z.string().min(1),
});

export const QuerySnapshotOutputSchema = z.object({
  teamId: z.string().min(1),
  sprintId: z.string().min(1),
  meanUtilization: z.number(),
  coefficientOfVariation: z.number(),
  overloadedMemberIds: z.array(z.string()),
  availableMemberIds: z.array(z.string()),
});

export const queryWorkloadSnapshotTool: ToolDefinition<
  typeof QuerySnapshotInputSchema,
  typeof QuerySnapshotOutputSchema
> = {
  name: "query_workload_snapshot",
  description:
    "Reads normalized sprint metrics (issues, PR reviews, on-call, PTO) for a team.",
  inputSchema: QuerySnapshotInputSchema,
  outputSchema: QuerySnapshotOutputSchema,
};

export const SimulateReassignmentInputSchema = z.object({
  issueId: z.string().min(1),
  toMemberId: z.string().min(1),
});

export const SimulateReassignmentOutputSchema = z.object({
  feasible: z.boolean(),
  rejectionReasons: z.array(z.string()),
  issueId: z.string(),
  fromMemberId: z.string(),
  toMemberId: z.string(),
  matchedSkills: z.array(z.string()),
  fromUtilizationBefore: z.number(),
  fromUtilizationAfter: z.number(),
  toUtilizationBefore: z.number(),
  toUtilizationAfter: z.number(),
  cvBefore: z.number(),
  cvAfter: z.number(),
  cvDelta: z.number(),
});

export const simulateReassignmentTool: ToolDefinition<
  typeof SimulateReassignmentInputSchema,
  typeof SimulateReassignmentOutputSchema
> = {
  name: "simulate_reassignment",
  description:
    "Dry-run what-if simulation of reassigning an issue against WIP, PTO, on-call, and skill constraints.",
  inputSchema: SimulateReassignmentInputSchema,
  outputSchema: SimulateReassignmentOutputSchema,
};

export type SimulationResult = z.infer<typeof SimulateReassignmentOutputSchema>;

export interface WorkloadToolbox {
  getSnapshot(): TeamWorkloadSnapshot;
  querySnapshot: ToolExecutor<
    typeof QuerySnapshotInputSchema,
    typeof QuerySnapshotOutputSchema
  >;
  simulateReassignment: ToolExecutor<
    typeof SimulateReassignmentInputSchema,
    typeof SimulateReassignmentOutputSchema
  >;
  applyReassignment(
    issueId: string,
    toMemberId: string,
    policy: AutomationPolicy,
    runId: string,
    audit: AuditLogger,
    policyLog: PolicyDecisionLog,
  ): {
    applied: boolean;
    outcome: "allow" | "require_review" | "deny";
    reason: string;
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function createWorkloadToolbox(initialSignals: WorkloadSignals): WorkloadToolbox {
  let signals: WorkloadSignals = structuredClone(initialSignals);

  const getSnapshot = (): TeamWorkloadSnapshot =>
    buildTeamWorkloadSnapshot(signals);

  const querySnapshot: WorkloadToolbox["querySnapshot"] = async (input) => {
    const parsed = QuerySnapshotInputSchema.parse(input);
    if (parsed.teamId !== signals.teamId || parsed.sprintId !== signals.sprintId) {
      throw new Error(
        `No snapshot for team=${parsed.teamId} sprint=${parsed.sprintId}`,
      );
    }
    const snap = getSnapshot();
    return QuerySnapshotOutputSchema.parse({
      teamId: snap.teamId,
      sprintId: snap.sprintId,
      meanUtilization: snap.meanUtilization,
      coefficientOfVariation: snap.coefficientOfVariation,
      overloadedMemberIds: snap.overloadedMemberIds,
      availableMemberIds: snap.availableMemberIds,
    });
  };

  const simulateReassignment: WorkloadToolbox["simulateReassignment"] = async (
    input,
  ) => {
    const parsed = SimulateReassignmentInputSchema.parse(input);
    const issue = signals.issues.find((i) => i.id === parsed.issueId);
    if (!issue) {
      throw new Error(`Unknown issueId: ${parsed.issueId}`);
    }

    const before = getSnapshot();
    const fromMetrics = before.memberMetrics.find(
      (m) => m.memberId === issue.assigneeId,
    );
    const toMetrics = before.memberMetrics.find(
      (m) => m.memberId === parsed.toMemberId,
    );
    if (!fromMetrics || !toMetrics) {
      throw new Error(
        `Unknown member in reassignment: from=${issue.assigneeId} to=${parsed.toMemberId}`,
      );
    }

    const simulatedSignals: WorkloadSignals = {
      ...signals,
      issues: signals.issues.map((item) =>
        item.id === issue.id ? { ...item, assigneeId: parsed.toMemberId } : item,
      ),
    };
    const after = buildTeamWorkloadSnapshot(simulatedSignals);
    const fromAfter = after.memberMetrics.find(
      (m) => m.memberId === issue.assigneeId,
    )!;
    const toAfter = after.memberMetrics.find(
      (m) => m.memberId === parsed.toMemberId,
    )!;

    const rejectionReasons: string[] = [];
    if (issue.assigneeId === parsed.toMemberId) {
      rejectionReasons.push("Issue is already assigned to target member");
    }
    if (toMetrics.effectiveCapacityPoints <= 0) {
      rejectionReasons.push("Target member has zero effective capacity (full PTO)");
    }
    if (toMetrics.isPrimaryOnCall) {
      rejectionReasons.push("Target member is primary on-call this sprint");
    }
    if (toAfter.wipOverLimit) {
      rejectionReasons.push(
        `Move exceeds target WIP limit (${toAfter.wipCount}/${toAfter.wipLimit})`,
      );
    }
    if (toAfter.utilizationRatio > 1.0) {
      rejectionReasons.push(
        `Target utilization would reach ${toAfter.utilizationRatio} (> 1.0)`,
      );
    }

    const matchedSkills = issue.requiredSkills.filter((skill) =>
      toMetrics.skills.includes(skill),
    );
    if (issue.requiredSkills.length > 0 && matchedSkills.length === 0) {
      rejectionReasons.push(
        `Target lacks required skills (${issue.requiredSkills.join(", ")})`,
      );
    }

    const cvDelta = round2(
      after.coefficientOfVariation - before.coefficientOfVariation,
    );
    if (after.stdDevUtilization >= before.stdDevUtilization) {
      rejectionReasons.push(
        `Move does not reduce team utilization spread (stdDev ${before.stdDevUtilization} -> ${after.stdDevUtilization})`,
      );
    }

    return SimulateReassignmentOutputSchema.parse({
      feasible: rejectionReasons.length === 0,
      rejectionReasons,
      issueId: issue.id,
      fromMemberId: issue.assigneeId,
      toMemberId: parsed.toMemberId,
      matchedSkills,
      fromUtilizationBefore: fromMetrics.utilizationRatio,
      fromUtilizationAfter: fromAfter.utilizationRatio,
      toUtilizationBefore: toMetrics.utilizationRatio,
      toUtilizationAfter: toAfter.utilizationRatio,
      cvBefore: before.coefficientOfVariation,
      cvAfter: after.coefficientOfVariation,
      cvDelta,
    });
  };

  const applyReassignment: WorkloadToolbox["applyReassignment"] = (
    issueId,
    toMemberId,
    policy,
    runId,
    audit,
    policyLog,
  ) => {
    const issue = signals.issues.find((i) => i.id === issueId);
    if (!issue) {
      recordPolicyDecision(policyLog, {
        runId,
        decision: "deny",
        reason: "denied_by_policy",
        detail: `Issue ${issueId} not found`,
      });
      return { applied: false, outcome: "deny", reason: "Issue not found" };
    }

    // RBAC check: only EM, TPM, or admin can authorize ticket writes.
    if (policy.actorRole === "ic") {
      recordPolicyDecision(policyLog, {
        runId,
        decision: "deny",
        reason: "denied_by_policy",
        detail: "RBAC: IC role cannot mutate issue assignments",
        metadata: { issueId, toMemberId },
      });
      return {
        applied: false,
        outcome: "deny",
        reason: "RBAC: IC role has read-only access",
      };
    }

    if (!policy.autoReassignEnabled) {
      recordPolicyDecision(policyLog, {
        runId,
        decision: "require_review",
        reason: "requires_human_review",
        detail: "Default safe mode: recommendations require manager approval",
        metadata: { issueId, fromMemberId: issue.assigneeId, toMemberId },
      });
      return {
        applied: false,
        outcome: "require_review",
        reason: "Awaiting human approval (autoReassignEnabled=false)",
      };
    }

    if (!policy.allowAutoMoveForPriorities.includes(issue.priority)) {
      recordPolicyDecision(policyLog, {
        runId,
        decision: "require_review",
        reason: "requires_human_review",
        detail: `Priority ${issue.priority} requires explicit manager confirmation`,
        metadata: { issueId, priority: issue.priority },
      });
      return {
        applied: false,
        outcome: "require_review",
        reason: `Priority ${issue.priority} is excluded from auto-reassign`,
      };
    }

    const previousAssignee = issue.assigneeId;
    signals = {
      ...signals,
      issues: signals.issues.map((item) =>
        item.id === issueId ? { ...item, assigneeId: toMemberId } : item,
      ),
    };

    recordPolicyDecision(policyLog, {
      runId,
      decision: "allow",
      reason: "allowed_by_default",
      detail: `Bounded auto-move approved for ${issueId}`,
      metadata: { issueId, fromMemberId: previousAssignee, toMemberId },
    });

    audit.log({
      runId,
      actor: `role:${policy.actorRole}`,
      action: "issue.reassigned",
      resource: `issue:${issueId}`,
      metadata: { fromMemberId: previousAssignee, toMemberId },
    });

    return {
      applied: true,
      outcome: "allow",
      reason: "Applied under bounded automation policy",
    };
  };

  return {
    getSnapshot,
    querySnapshot,
    simulateReassignment,
    applyReassignment,
  };
}
