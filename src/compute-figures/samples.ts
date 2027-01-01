/**
 * THE COMPUTE SERVER'S ANSWER AS SAMPLES (A11-1261), under the names and labels the other hosts' figures have. The answer is another machine's words, so each
 * sample is built from a field known here and takes only a finite number: an unknown field or a text is never sent on, not even as a label.
 */
import type { Sample } from "../fleet-figures/figures.ts";

const HOST = "compute-server";
const CPU_MODES = ["user", "nice", "system", "idle", "io_wait"];
/** The gate's names of a processor's sensor, and the name the other hosts' collector gives the heat it reads. */
const SENSORS = { k10temp: "k10temp Tctl", coretemp: "coretemp Package id 0" };
/** The gate's names of the two disks, and the mount each is. */
const MOUNTS = { root: "/", home: "/home" };

const object = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

/** One sample, or none where the answer holds no finite number there. */
const sample = (name: string, value: unknown, labels: Record<string, string> = {}): Sample[] =>
  (typeof value === "number" && Number.isFinite(value) ? [{ name, labels: { ...labels, host: HOST }, value }] : []);

const processorSamples = (answer: Record<string, unknown>): Sample[] => Object.entries(object(answer.cpu_seconds))
  .filter(([cpu]) => /^\d+$/.test(cpu))
  .flatMap(([cpu, modes]) => CPU_MODES.flatMap((mode) => sample("host_cpu_seconds_total", object(modes)[mode], { cpu, mode })));

const loadSamples = (answer: Record<string, unknown>): Sample[] =>
  ["1", "5", "15"].flatMap((minutes) => sample(`host_load${minutes}`, object(answer.load)[minutes]));

const pressureSamples = (answer: Record<string, unknown>): Sample[] => ["cpu", "memory", "io"].flatMap((resource) =>
  ["some", "full"].flatMap((kind) => sample("host_pressure_seconds_total", object(object(answer.pressure_seconds)[resource])[kind], { resource, kind })));

/** Used over what a user can have, as the other hosts' collector counts it: the blocks kept for root are in neither. */
function usedRatio(used: unknown, available: unknown): number | undefined {
  if (typeof used !== "number" || typeof available !== "number" || !(used + available > 0)) return undefined;
  return used / (used + available);
}

const diskSamples = (answer: Record<string, unknown>): Sample[] => Object.entries(MOUNTS).flatMap(([disk, mountpoint]) => {
  const { total, used, available } = object(object(answer.disk_bytes)[disk]);
  return [
    ...sample("host_filesystem_total_bytes", total, { mountpoint }),
    ...sample("host_filesystem_used_bytes", used, { mountpoint }),
    ...sample("host_filesystem_free_bytes", available, { mountpoint }),
    ...sample("host_filesystem_used_ratio", usedRatio(used, available), { mountpoint }),
  ];
});

export function samplesOf(answer: unknown): Sample[] {
  const told = object(answer);
  return [
    ...sample("host_logical_cpus", told.logical_cpus),
    ...processorSamples(told),
    ...loadSamples(told),
    ...pressureSamples(told),
    ...sample("host_memory_total_bytes", object(told.memory_bytes).total),
    ...sample("host_memory_available_bytes", object(told.memory_bytes).available),
    ...diskSamples(told),
    ...Object.entries(SENSORS).flatMap(([sensor, component]) => sample("host_temperature_celsius", object(told.temperature_celsius)[sensor], { component })),
    ...["running", "waiting"].flatMap((state) => sample("a11y_compute_passes", object(told.passes)[state], { state })),
  ];
}
