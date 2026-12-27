/**
 * THE WIRE FORM OF PROMETHEUS REMOTE WRITE (A11-1061): a `WriteRequest` in protobuf, in a snappy block. Written here because control holds no dependency
 * for either (ADR 0012). The snappy block is all literals, which the format allows: nothing is compressed, and a fleet's figures are a few kilobytes.
 */
import type { Sample } from "./figures.ts";

export const REMOTE_WRITE_HEADERS = { "content-type": "application/x-protobuf", "content-encoding": "snappy", "x-prometheus-remote-write-version": "0.1.0" };

/** The longest literal a two-byte length can say. */
const CHUNK = 65_536;

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let left = BigInt(value);
  while (left >= 0x80n) { bytes.push(Number(left & 0x7fn) | 0x80); left >>= 7n; }
  bytes.push(Number(left));
  return Buffer.from(bytes);
}

/** A length-delimited field. */
const field = (number: number, content: Buffer): Buffer => Buffer.concat([varint((number << 3) | 2), varint(content.length), content]);

function seriesOf({ name, labels, value }: Sample, at: number): Buffer {
  // Remote write asks for the labels in order of their names; `__name__` sorts before any lower-case name.
  const pairs = Object.entries({ __name__: name, ...labels }).sort(([a], [b]) => (a < b ? -1 : 1));
  const double = Buffer.alloc(8);
  double.writeDoubleLE(value);
  const point = Buffer.concat([varint((1 << 3) | 1), double, varint(2 << 3), varint(at)]);
  return Buffer.concat([...pairs.map(([key, text]) => field(1, Buffer.concat([field(1, Buffer.from(key)), field(2, Buffer.from(text))]))), field(2, point)]);
}

export function snappyBlock(data: Buffer): Buffer {
  const parts = [varint(data.length)];
  for (let from = 0; from < data.length; from += CHUNK) {
    const literal = data.subarray(from, from + CHUNK);
    // Tag 61: a literal whose length, less one, follows in two bytes.
    const tag = Buffer.from([61 << 2, 0, 0]);
    tag.writeUInt16LE(literal.length - 1, 1);
    parts.push(tag, literal);
  }
  return Buffer.concat(parts);
}

/** One request holding each sample at `at` (milliseconds). */
export const remoteWriteBody = (samples: Sample[], at: number): Buffer => snappyBlock(Buffer.concat(samples.map((sample) => field(1, seriesOf(sample, at)))));
