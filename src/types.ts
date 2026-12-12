import { z } from "zod";

export const SkillSchema = z.string().min(1);

export const TeamMemberSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  level: z.enum(["L3", "L4", "L5", "L6"]),
  skills: z.array(SkillSchema).min(1),
  wipLimit: z.number().int().positive(),
  weeklyCapacityPoints: z.number().positive(),
  timezone: z.string().min(1),
  careerGoal: z.string().optional(),
});

export type TeamMember = z.infer<typeof TeamMemberSchema>;

export const IssueSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  assigneeId: z.string().min(1),
  storyPoints: z.number().positive(),
  priority: z.enum(["P0", "P1", "P2", "P3"]),
  state: z.enum(["todo", "in_progress", "in_review"]),
  requiredSkills: z.array(SkillSchema),
  sprintId: z.string().min(1),
});

export type Issue = z.infer<typeof IssueSchema>;

export const PullRequestReviewSchema = z.object({
  prId: z.string().min(1),
  reviewerId: z.string().min(1),
  repo: z.string().min(1),
  ageHours: z.number().nonnegative(),
  complexity: z.enum(["small", "medium", "large"]),
});

export type PullRequestReview = z.infer<typeof PullRequestReviewSchema>;

export const OnCallRotationSchema = z.object({
  engineerId: z.string().min(1),
  isPrimary: z.boolean(),
  incidentCountThisSprint: z.number().int().nonnegative(),
  onCallHours: z.number().nonnegative(),
});

export type OnCallRotation = z.infer<typeof OnCallRotationSchema>;

export const PtoEntrySchema = z.object({
  engineerId: z.string().min(1),
  ptoDaysInSprint: z.number().nonnegative(),
  totalSprintDays: z.number().positive(),
});

export type PtoEntry = z.infer<typeof PtoEntrySchema>;

export const WorkloadSignalsSchema = z.object({
  teamId: z.string().min(1),
  sprintId: z.string().min(1),
  generatedAtIso: z.string().min(1),
  members: z.array(TeamMemberSchema).min(1),
  issues: z.array(IssueSchema),
  reviews: z.array(PullRequestReviewSchema),
  onCall: z.array(OnCallRotationSchema),
  pto: z.array(PtoEntrySchema),
});

export type WorkloadSignals = z.infer<typeof WorkloadSignalsSchema>;

export interface MemberWorkloadMetrics {
  memberId: string;
  name: string;
  level: TeamMember["level"];
  skills: string[];
  wipCount: number;
  wipLimit: number;
  wipOverLimit: boolean;
  assignedStoryPoints: number;
  reviewLoadPoints: number;
  incidentLoadPoints: number;
  totalLoadPoints: number;
  ptoDays: number;
  totalSprintDays: number;
  isPrimaryOnCall: boolean;
  effectiveCapacityPoints: number;
  utilizationRatio: number;
  status: "overloaded" | "balanced" | "underutilized";
}

export interface TeamWorkloadSnapshot {
  teamId: string;
  sprintId: string;
  snapshotVersion: string;
  memberMetrics: MemberWorkloadMetrics[];
  meanUtilization: number;
  stdDevUtilization: number;
  coefficientOfVariation: number;
  overloadedMemberIds: string[];
  availableMemberIds: string[];
}

export const AutomationPolicySchema = z.object({
  actorRole: z.enum(["ic", "em", "tpm", "admin"]),
  autoReassignEnabled: z.boolean().default(false),
  maxAutoMovesPerRun: z.number().int().nonnegative().default(1),
  allowAutoMoveForPriorities: z
    .array(z.enum(["P0", "P1", "P2", "P3"]))
    .default(["P2", "P3"]),
  maxTargetUtilizationAfterMove: z.number().positive().default(0.95),
});

export type AutomationPolicy = z.infer<typeof AutomationPolicySchema>;

export type RebalanceActionType = "reassign" | "wip_limit" | "scope_cut";

export interface RebalanceRecommendation {
  id: string;
  actionType: RebalanceActionType;
  issueId: string;
  issueTitle: string;
  fromMemberId: string;
  toMemberId?: string;
  rationale: string;
  evidence: {
    fromUtilizationBefore: number;
    fromUtilizationAfter: number;
    toUtilizationBefore?: number;
    toUtilizationAfter?: number;
    projectedCvDelta: number;
    matchedSkills: string[];
  };
  confidence: "high" | "medium" | "low";
  policyOutcome: "allow" | "require_review" | "deny";
  policyReason: string;
  applied: boolean;
}

export interface RebalancePlan {
  planId: string;
  runId: string;
  teamId: string;
  sprintId: string;
  query: string;
  baselineSnapshot: TeamWorkloadSnapshot;
  projectedSnapshot: TeamWorkloadSnapshot;
  recommendations: RebalanceRecommendation[];
  narrative: string;
  auditEventCount: number;
  policyDecisionCount: number;
}
