/**
 * `fleet job agreement --dir <fetched job dir>` (A11-694): the self-agreement report of a finished job, recomputed from the files `fleet job fetch`
 * wrote, without the service. A job's stored manifest keeps the report as it was worked out when the job ended; this reads the records again with the
 * rules of today. Read-only. The only impure part is the file reads it is handed.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { passesOfJob, selfAgreementOf } from "./self-agreement.ts";
import type { SelfAgreement } from "./self-agreement.ts";
import { selfAgreementLines } from "./view.ts";

export type FetchedManifest = {
  pages: string[];
  passes: number;
  eachBox?: boolean;
  captures: { page: string; pass: number; file: string; status: string }[];
};

/** A refusal the caller prints as a usage error. */
export class AgreementUsageError extends Error {}

export type ReadFile = (path: string) => string;

const isManifest = (value: unknown): value is FetchedManifest => {
  const m = value as Partial<FetchedManifest> | null;
  return typeof m === "object" && m !== null && Array.isArray(m.pages) && typeof m.passes === "number" && Array.isArray(m.captures);
};

/** The report of the fetched job in `dir`, leaving out `withoutPages`. Throws {@link AgreementUsageError} for a directory that holds no readable manifest, or a page the job does not have. */
export function agreementOfFetch({ dir, withoutPages = [], read = (path) => readFileSync(path, "utf8") }: { dir: string; withoutPages?: string[]; read?: ReadFile }): SelfAgreement {
  const root = resolve(dir);
  let manifest: unknown;
  try { manifest = JSON.parse(read(join(root, "manifest.json"))); } catch (cause) { throw new AgreementUsageError(`${root}/manifest.json cannot be read (${(cause as Error).message}); fetch the job first: fleet job fetch <id> --to <dir>`); }
  if (!isManifest(manifest)) throw new AgreementUsageError(`${root}/manifest.json has no pages, passes and captures`);
  const unknown = withoutPages.filter((page) => !manifest.pages.includes(page));
  if (unknown.length) throw new AgreementUsageError(`the job has no page ${unknown.map((page) => JSON.stringify(page)).join(", ")}`);
  const readRecord = (file: string) => { try { return JSON.parse(read(join(root, file))) as { status: number; capture: unknown }; } catch { return null; } };
  const kept = { ...manifest, pages: manifest.pages.filter((page) => !withoutPages.includes(page)) };
  const passes = passesOfJob(kept, manifest.captures, readRecord);
  if (typeof passes === "string") throw new AgreementUsageError(passes);
  return selfAgreementOf(passes);
}

/** The lines `fleet job status` prints for the report. */
export const agreementLines = (report: SelfAgreement): string[] => selfAgreementLines({ selfAgreement: report, selfAgreementReason: null });
