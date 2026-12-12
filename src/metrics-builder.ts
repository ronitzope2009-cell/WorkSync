import {
  WorkloadSignalsSchema,
  type MemberWorkloadMetrics,
  type PullRequestReview,
  type TeamWorkloadSnapshot,
  type WorkloadSignals,
} from "./types.js";

const REVIEW_COMPLEXITY_POINTS: Record<PullRequestReview["complexity"], number> = {
  small: 0.5,
  medium: 1.0,
  large: 2.0,
};

const INCIDENT_LOAD_POINTS = 1.5;
const PRIMARY_ONCALL_CAPACITY_RESERVE = 0.25;
const OVERLOADED_UTILIZATION_THRESHOLD = 1.05;
const UNDERUTILIZED_UTILIZATION_THRESHOLD = 0.7;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Normalizes raw tracker, PR review, on-call, and PTO signals into a team
 * workload snapshot with utilization ratios and outlier coefficient of variation.
 */
export function buildTeamWorkloadSnapshot(
  rawSignals: WorkloadSignals,
  snapshotVersion = "v1",
): TeamWorkloadSnapshot {
  const signals = WorkloadSignalsSchema.parse(rawSignals);

  const ptoByEngineer = new Map(signals.pto.map((p) => [p.engineerId, p]));
  const onCallByEngineer = new Map(
    signals.onCall.map((o) => [o.engineerId, o]),
  );

  const memberMetrics: MemberWorkloadMetrics[] = signals.members.map((member) => {
    const memberIssues = signals.issues.filter((i) => i.assigneeId === member.id);
    const activeWipIssues = memberIssues.filter(
      (i) => i.state === "in_progress" || i.state === "in_review",
    );
    const assignedStoryPoints = memberIssues.reduce(
      (sum, issue) => sum + issue.storyPoints,
      0,
    );

    const memberReviews = signals.reviews.filter(
      (r) => r.reviewerId === member.id,
    );
    const reviewLoadPoints = memberReviews.reduce((sum, review) => {
      const base = REVIEW_COMPLEXITY_POINTS[review.complexity];
      const staleMultiplier = review.ageHours > 24 ? 1.25 : 1;
      return sum + base * staleMultiplier;
    }, 0);

    const onCall = onCallByEngineer.get(member.id);
    const isPrimaryOnCall = onCall?.isPrimary ?? false;
    const incidentLoadPoints =
      (onCall?.incidentCountThisSprint ?? 0) * INCIDENT_LOAD_POINTS;

    const pto = ptoByEngineer.get(member.id);
    const ptoDays = pto?.ptoDaysInSprint ?? 0;
    const totalSprintDays = pto?.totalSprintDays ?? 10;
    const availabilityFactor = Math.max(
      0,
      1 - Math.min(ptoDays, totalSprintDays) / totalSprintDays,
    );

    const onCallFactor = isPrimaryOnCall
      ? 1 - PRIMARY_ONCALL_CAPACITY_RESERVE
      : 1;

    // 2-week sprint baseline = 2 * weeklyCapacityPoints.
    const rawSprintCapacity = member.weeklyCapacityPoints * 2;
    const effectiveCapacityPoints = round2(
      rawSprintCapacity * availabilityFactor * onCallFactor,
    );

    const totalLoadPoints = round2(
      assignedStoryPoints + reviewLoadPoints + incidentLoadPoints,
    );

    const utilizationRatio =
      effectiveCapacityPoints > 0
        ? round2(totalLoadPoints / effectiveCapacityPoints)
        : totalLoadPoints > 0
          ? 9.99
          : 0;

    const wipOverLimit = activeWipIssues.length > member.wipLimit;

    const status: MemberWorkloadMetrics["status"] =
      utilizationRatio >= OVERLOADED_UTILIZATION_THRESHOLD || wipOverLimit
        ? "overloaded"
        : utilizationRatio <= UNDERUTILIZED_UTILIZATION_THRESHOLD
          ? "underutilized"
          : "balanced";

    return {
      memberId: member.id,
      name: member.name,
      level: member.level,
      skills: member.skills,
      wipCount: activeWipIssues.length,
      wipLimit: member.wipLimit,
      wipOverLimit,
      assignedStoryPoints: round2(assignedStoryPoints),
      reviewLoadPoints: round2(reviewLoadPoints),
      incidentLoadPoints: round2(incidentLoadPoints),
      totalLoadPoints,
      ptoDays,
      totalSprintDays,
      isPrimaryOnCall,
      effectiveCapacityPoints,
      utilizationRatio,
      status,
    };
  });

  const n = memberMetrics.length;
  const meanUtilization = round2(
    memberMetrics.reduce((sum, m) => sum + m.utilizationRatio, 0) / n,
  );
  const variance =
    memberMetrics.reduce(
      (sum, m) => sum + (m.utilizationRatio - meanUtilization) ** 2,
      0,
    ) / n;
  const stdDevUtilization = round2(Math.sqrt(variance));
  const coefficientOfVariation =
    meanUtilization > 0 ? round2(stdDevUtilization / meanUtilization) : 0;

  return {
    teamId: signals.teamId,
    sprintId: signals.sprintId,
    snapshotVersion,
    memberMetrics,
    meanUtilization,
    stdDevUtilization,
    coefficientOfVariation,
    overloadedMemberIds: memberMetrics
      .filter((m) => m.status === "overloaded")
      .map((m) => m.memberId),
    availableMemberIds: memberMetrics
      .filter((m) => m.status === "underutilized" && m.effectiveCapacityPoints > 0)
      .map((m) => m.memberId),
  };
}
