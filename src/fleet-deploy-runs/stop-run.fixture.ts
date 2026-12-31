/**
 * THE DEPLOY AS A PROCESS A SIGNAL CAN REACH (A11-1163): `runBehindTheGates` against a test's control machine, with the real `process.exit` and the real
 * signal handlers. It says what it has reached on stdout.
 *
 *     node stop-run.fixture.ts <control machine's folder> waiting|waking|playing
 */
import { controlMachine } from "./control.fixture.ts";

const [root, phase] = process.argv.slice(2);
const say = (line: string) => process.stdout.write(`${line}\n`);
// Held open, as a child process or a socket would hold the real run.
setInterval(() => {}, 1_000);

await controlMachine(root!).run({
  holder: "stopped", boxes: "a11y-worker-7", echo: true,
  waitMinutes: phase === "waiting" ? 5 : undefined,
  over: phase === "waking" ? { wake: ["a11y-worker-7"] } : {},
  deps: {
    exit: (status) => process.exit(status),
    wait: async () => {
      say(`at:${phase}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    },
    wakeDeps: {
      run: () => {
        say("at:waking");
        return new Promise(() => {});
      },
      down: async () => [],
      say,
    },
  },
});
