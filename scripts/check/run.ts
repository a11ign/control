/** Runs every step whatever the one before did, so one run shows every failure, then says each in one line. */
import type { Outcome, Step } from "./plan.ts";

export interface StepResult extends Outcome {
  name: string;
  seconds: number;
}

function outcomeOf(step: Step, say: (line: string) => void): Outcome {
  try {
    return step.run();
  } catch (error) {
    say((error as Error).message);
    return { passed: false };
  }
}

export function runSteps(steps: readonly Step[], say: (line: string) => void, now: () => number = Date.now): StepResult[] {
  return steps.map((step) => {
    say(`\n=== ${step.name}`);
    const start = now();
    const outcome = outcomeOf(step, say);
    return { name: step.name, seconds: Math.round((now() - start) / 1000), ...outcome };
  });
}

export function summary(results: readonly StepResult[]): string[] {
  return results.flatMap(({ name, passed, seconds, notes = [] }) => [`${passed ? "passed" : "FAILED"} ${seconds}s ${name}`, ...notes.map((note) => `  ${note}`)]);
}

export const exitCode = (results: readonly StepResult[]): number => (results.every((result) => result.passed) ? 0 : 1);
