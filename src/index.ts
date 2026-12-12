import path from "node:path";
import { fileURLToPath } from "node:url";
import { mockSprintSignals } from "./mock-data.js";
import { generateJsonPlan, generateMarkdownPlan } from "./report-generator.js";
import { runWorkloadOptimization } from "./workload-agent.js";

export { buildTeamWorkloadSnapshot } from "./metrics-builder.js";
export { mockSprintSignals } from "./mock-data.js";
export { generateJsonPlan, generateMarkdownPlan } from "./report-generator.js";
export {
  createWorkloadToolbox,
  queryWorkloadSnapshotTool,
  simulateReassignmentTool,
} from "./tools.js";
export { runWorkloadOptimization } from "./workload-agent.js";
export type * from "./types.js";

async function main(): Promise<void> {
  const autoMove = process.argv.includes("--auto-move");
  const queryArg = process.argv.find((arg) => arg.startsWith("--query="));
  const query = queryArg
    ? queryArg.slice("--query=".length)
    : "Who is overloaded this sprint and what safe reassignments do you recommend?";

  const { plan } = await runWorkloadOptimization(mockSprintSignals(), {
    query,
    policy: {
      actorRole: "em",
      autoReassignEnabled: autoMove,
      maxAutoMovesPerRun: 1,
    },
    sink: (line) => process.stderr.write(`${line}\n`),
  });

  process.stdout.write(generateMarkdownPlan(plan));
  process.stdout.write("\n\n--- json summary ---\n");
  process.stdout.write(
    generateJsonPlan({
      ...plan,
      // Keep CLI output focused while full object is returned programmatically.
      baselineSnapshot: plan.baselineSnapshot,
      projectedSnapshot: plan.projectedSnapshot,
    }),
  );
  process.stdout.write("\n");
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const selfPath = path.resolve(fileURLToPath(import.meta.url));
if (entryPath !== "" && entryPath === selfPath) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
