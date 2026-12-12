import { describe, expect, it } from "vitest";
import {
  buildTeamWorkloadSnapshot,
  createWorkloadToolbox,
  generateMarkdownPlan,
  mockSprintSignals,
  runWorkloadOptimization,
} from "../src/index.js";

describe("buildTeamWorkloadSnapshot", () => {
  it("accounts for PTO, primary on-call capacity reserve, PR reviews, and incidents", () => {
    const signals = mockSprintSignals();
    const snap = buildTeamWorkloadSnapshot(signals);

    const alice = snap.memberMetrics.find((m) => m.memberId === "eng-alice")!;
    // Alice: 8 * 2 = 16 raw capacity, 0.75 primary on-call factor = 12.0 effective cap
    expect(alice.effectiveCapacityPoints).toBe(12);
    expect(alice.isPrimaryOnCall).toBe(true);
    expect(alice.incidentLoadPoints).toBe(4.5); // 3 incidents * 1.5
    expect(alice.status).toBe("overloaded");

    const bob = snap.memberMetrics.find((m) => m.memberId === "eng-bob")!;
    // Bob: 16 raw * 0.5 availability (5/10 PTO days) = 8.0 effective cap
    expect(bob.effectiveCapacityPoints).toBe(8);
    expect(bob.ptoDays).toBe(5);

    expect(snap.overloadedMemberIds).toContain("eng-alice");
    expect(snap.availableMemberIds).toContain("eng-carol");
  });
});

describe("simulateReassignment", () => {
  it("rejects moves to primary on-call or full-PTO engineers and accepts valid skill-matched moves", async () => {
    const signals = mockSprintSignals();
    signals.issues = signals.issues.filter((i) => i.assigneeId !== "eng-dan");
    signals.pto.push({
      engineerId: "eng-dan",
      ptoDaysInSprint: 10,
      totalSprintDays: 10,
    });
    const toolbox = createWorkloadToolbox(signals);

    // Moving PLAT-402 (postgres, typescript) to Dan (10/10 PTO) must fail
    const ptoMove = await toolbox.simulateReassignment({
      issueId: "PLAT-402",
      toMemberId: "eng-dan",
    });
    expect(ptoMove.feasible).toBe(false);
    expect(ptoMove.rejectionReasons.some((r) => r.includes("PTO"))).toBe(true);

    // Moving PLAT-402 (postgres, typescript) to Carol (postgres, typescript, spare capacity) succeeds
    const validMove = await toolbox.simulateReassignment({
      issueId: "PLAT-402",
      toMemberId: "eng-carol",
    });
    expect(validMove.feasible).toBe(true);
    expect(validMove.cvDelta).toBeLessThan(0);
    expect(validMove.matchedSkills).toEqual(["postgres", "typescript"]);
  });
});

describe("runWorkloadOptimization", () => {
  it("never performs silent ticket writes by default (requires human review)", async () => {
    const signals = mockSprintSignals();
    const { plan, policyLog } = await runWorkloadOptimization(signals);

    expect(plan.recommendations.length).toBeGreaterThan(0);
    expect(plan.recommendations.every((r) => !r.applied)).toBe(true);
    expect(
      plan.projectedSnapshot.coefficientOfVariation,
    ).toBeLessThan(plan.baselineSnapshot.coefficientOfVariation);
    // No reassignment target becomes overloaded after cumulative moves.
    expect(
      plan.projectedSnapshot.overloadedMemberIds.filter(
        (id) => id !== "eng-alice",
      ),
    ).toEqual([]);
    const aliceBefore = plan.baselineSnapshot.memberMetrics.find(
      (m) => m.memberId === "eng-alice",
    )!;
    const aliceAfter = plan.projectedSnapshot.memberMetrics.find(
      (m) => m.memberId === "eng-alice",
    )!;
    expect(aliceAfter.utilizationRatio).toBeLessThan(
      aliceBefore.utilizationRatio,
    );
    expect(
      policyLog.entries.some((e) => e.decision === "require_review"),
    ).toBe(true);

    const md = generateMarkdownPlan(plan);
    expect(md).toContain("Team Workload Rebalance Plan");
    expect(md).toContain("PLAT-402");
  });

  it("applies bounded auto-moves only when explicitly enabled and allowed by RBAC", async () => {
    const signals = mockSprintSignals();
    const { plan, audit } = await runWorkloadOptimization(signals, {
      policy: {
        actorRole: "em",
        autoReassignEnabled: true,
        maxAutoMovesPerRun: 1,
        allowAutoMoveForPriorities: ["P2", "P3"],
      },
    });

    const applied = plan.recommendations.filter((r) => r.applied);
    expect(applied).toHaveLength(1);
    expect(audit.events.some((e) => e.action === "issue.reassigned")).toBe(true);
  });

  it("denies writes for IC role under RBAC and redacts PII in queries", async () => {
    const signals = mockSprintSignals();
    const { plan, policyLog } = await runWorkloadOptimization(signals, {
      query: "Check workload for alice.chen@example.com",
      policy: {
        actorRole: "ic",
        autoReassignEnabled: true,
      },
    });

    expect(plan.query).not.toContain("alice.chen@example.com");
    expect(plan.query).toContain("[REDACTED]");
    expect(plan.recommendations.every((r) => !r.applied)).toBe(true);
    expect(policyLog.entries.some((e) => e.decision === "deny")).toBe(true);
  });
});
