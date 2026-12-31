/**
 * `fleet:own-nvda` AS A PROCESS A SIGNAL CAN REACH (A11-1163): a put-back against a test's control machine, with a stand-in play.
 *
 *     node own-nvda-stop.fixture.ts <control machine's folder> <stand-in play> <put-back argument>...
 */
import { ownNvdaCommand, playDispatcher, type OwnNvdaDeps } from "../fleet-own-nvda.ts";
import { controlMachine } from "./control.fixture.ts";

const [root, standIn, ...args] = process.argv.slice(2);
const machine = controlMachine(root!);
const unused = () => { throw new Error("a put-back that is stopped does not get here"); };

process.exitCode = await ownNvdaCommand(args, {
  play: (playArgs, stopped) => playDispatcher(standIn!, playArgs, stopped),
  remote: (command: string) => machine.sh(command),
  say: (line) => process.stderr.write(line),
  send: unused, gh: unused, unzip: unused, askRelease: unused, leases: unused, production: unused, planeProduction: unused,
} as OwnNvdaDeps);
