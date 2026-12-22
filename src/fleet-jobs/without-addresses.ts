/** Raw play output still holds JSON's escapes, so the letter of a `\n` stands against an address that starts a line. */
const AFTER_ESCAPE = String.raw`(?<=\\[nrt])`;
const ADDRESS = new RegExp(String.raw`(?:${AFTER_ESCAPE}|\b)\d{1,3}(?:\.\d{1,3}){3}\b`, "g");

/** A job's records name a worker, never its address: each listed box's own becomes its name, and any other is not repeated. */
export function withoutAddresses(text: string, boxes: { name: string; host: string }[]): string {
  const named = boxes.reduce((said, { host, name }) =>
    said.replace(new RegExp(`(?:${AFTER_ESCAPE}|(?<![\\w.-]))${host.replaceAll(".", "\\.")}(?![\\w-]|\\.\\w)`, "g"), name), text);
  return named.replace(ADDRESS, "another address");
}
