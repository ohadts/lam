import { createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable, pipeline as connect } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { LamError } from "../errors/lam-error.js";

const BLOCK = 512;

export interface TarItem {
  name: string;
  type: "file" | "directory" | "link" | "other";
  size: number;
  /** Target of a link. */
  link: string;
}

/** Receives the content of one file. */
export interface TarSink {
  write(chunk: Buffer): void | Promise<void>;
  end?(): void | Promise<void>;
}

export type TarSource = { name: string } & (
  { content: Uint8Array } | { file: string; size: number }
);

const damaged = (path: string, what: string): LamError =>
  new LamError("LAM_E_ARCHIVE_INVALID", `${path} is not a complete tar archive: ${what}`);

type Sources = Iterable<TarSource> | AsyncIterable<TarSource>;

/** Write regular files into a new archive. Equal input gives equal bytes. */
export async function writeTar(path: string, sources: Sources): Promise<void> {
  const output = await open(path, "wx", 0o600);
  try {
    for await (const bytes of pieces(sources)) {
      for (let start = 0; start < bytes.length;) {
        start += (await output.write(bytes, start)).bytesWritten;
      }
    }
    await output.sync();
  } finally {
    await output.close();
  }
}

/** Like `writeTar`, compressed with gzip. */
export function writeTarGz(path: string, sources: Sources): Promise<void> {
  return pipeline(
    Readable.from(pieces(sources), { objectMode: false }),
    createGzip(),
    createWriteStream(path, { flags: "wx", mode: 0o600, flush: true }),
  );
}

async function* pieces(sources: Sources): AsyncGenerator<Uint8Array> {
  for await (const source of sources) {
    const size = "content" in source ? source.content.length : source.size;
    yield header(source.name, size);
    if ("content" in source) yield source.content;
    else {
      let written = 0;
      for await (const chunk of createReadStream(source.file, { highWaterMark: 1 << 20 })) {
        written += (chunk as Buffer).length;
        yield chunk as Buffer;
      }
      if (written !== size) throw new Error(`${source.file} changed while it was read`);
    }
    yield Buffer.alloc(padding(size));
  }
  yield Buffer.alloc(2 * BLOCK);
}

const padding = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK;

function header(name: string, size: number): Buffer {
  const block = Buffer.alloc(BLOCK);
  if (Buffer.byteLength(name) > 100) throw new Error(`the name ${name} is too long for an archive`);
  block.write(name, 0);
  block.write("0000644\0", 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  if (size < 8 ** 11) block.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  else {
    // Sizes from 8 GiB on are binary.
    block.writeBigUInt64BE(BigInt(size), 128);
    block[124] = 0x80;
  }
  block.write("00000000000\0", 136);
  block.write("0", 156);
  block.write("ustar\u000000", 257);
  block.write(`${checksum(block).toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

/** Sum of all bytes, counting the checksum itself as spaces. */
function checksum(block: Buffer): number {
  let sum = 0;
  for (let index = 0; index < BLOCK; index++) {
    sum += index >= 148 && index < 156 ? 32 : block[index]!;
  }
  return sum;
}

const text = (block: Buffer, start: number, end: number): string =>
  block.subarray(start, end).toString("utf8").replace(/\0.*$/s, "");

function numberAt(block: Buffer, start: number, end: number): number {
  if (block[start]! & 0x80) return Number(block.readBigUInt64BE(end - 8));
  return parseInt(text(block, start, end).trim() || "0", 8);
}

/** Longest name or extended header that is read into memory. */
const MAX_META = 1 << 20;

/**
 * Read an archive from its beginning to its end. `accept` is called for every entry and returns
 * where its content goes, or nothing to skip it. The archive is a file, which may be compressed with
 * gzip, or bytes with a name.
 */
export async function readTar(
  archive: string | { name: string; content: Uint8Array } | { name: string; gzip: true },
  accept: (item: TarItem) => TarSink | undefined | Promise<TarSink | undefined>,
): Promise<void> {
  const path = typeof archive === "string" ? archive : archive.name;
  const input: AsyncIterable<unknown> | Iterable<unknown> =
    typeof archive === "string"
      ? createReadStream(archive, { highWaterMark: 1 << 20 })
      : "gzip" in archive
        ? // Errors of the file reach the loop below through the last stream.
          connect(createReadStream(path), createGunzip(), () => undefined)
        : [Buffer.from(archive.content)];
  let pending = Buffer.alloc(0);
  let sink: TarSink | undefined;
  /** Bytes of the current content, and of the padding after it. */
  let content = 0;
  let skip = 0;
  let inContent = false;
  let ended = false;
  let next: { path?: string; size?: number; link?: string } = {};
  let meta: { kind: "x" | "L" | "K"; chunks: Buffer[] } | undefined;

  const finish = async (): Promise<void> => {
    inContent = false;
    if (meta) {
      const bytes = Buffer.concat(meta.chunks);
      if (meta.kind === "L") next.path = text(bytes, 0, bytes.length);
      else if (meta.kind === "K") next.link = text(bytes, 0, bytes.length);
      else next = { ...next, ...extended(bytes) };
      meta = undefined;
    } else await sink?.end?.();
    sink = undefined;
  };

  for await (const chunk of input) {
    let data = pending.length > 0 ? Buffer.concat([pending, chunk as Buffer]) : (chunk as Buffer);
    for (;;) {
      if (ended) break;
      if (inContent) {
        const part = data.subarray(0, content);
        if (part.length > 0) {
          if (meta) meta.chunks.push(Buffer.from(part));
          else await sink?.write(part);
        }
        content -= part.length;
        data = data.subarray(part.length);
        if (content > 0) break;
        await finish();
      }
      const skipped = Math.min(skip, data.length);
      skip -= skipped;
      data = data.subarray(skipped);
      if (skip > 0 || data.length < BLOCK) break;
      const block = data.subarray(0, BLOCK);
      data = data.subarray(BLOCK);
      if (block.every((byte) => byte === 0)) {
        ended = true;
        break;
      }
      if (numberAt(block, 148, 156) !== checksum(block)) throw damaged(path, "a header is broken");
      const flag = String.fromCharCode(block[156]!);
      const isMeta = flag === "x" || flag === "L" || flag === "K";
      const size = (isMeta ? undefined : next.size) ?? numberAt(block, 124, 136);
      if (!Number.isSafeInteger(size) || size < 0) throw damaged(path, "a size is broken");
      content = size;
      skip = padding(size);
      inContent = true;
      if (isMeta) {
        if (size > MAX_META) throw damaged(path, "a name is too long");
        meta = { kind: flag, chunks: [] };
      } else if (flag !== "g") {
        const prefix = text(block, 257, 262) === "ustar" ? text(block, 345, 500) : "";
        const name = text(block, 0, 100);
        const type =
          flag === "0" || flag === "\0" || flag === "7"
            ? "file"
            : flag === "5"
              ? "directory"
              : flag === "1" || flag === "2"
                ? "link"
                : "other";
        const item: TarItem = {
          name: next.path ?? (prefix ? `${prefix}/${name}` : name),
          type,
          size,
          link: next.link ?? text(block, 157, 257),
        };
        next = {};
        sink = await accept(item);
      }
      if (content === 0) await finish();
    }
    pending = Buffer.from(data);
  }
  if (!ended) throw damaged(path, "it ends too early");
}

/** Fields of a pax header: `<length> <key>=<value>\n`. */
function extended(bytes: Buffer): { path?: string; size?: number; link?: string } {
  const result: ReturnType<typeof extended> = {};
  for (let start = 0; start < bytes.length;) {
    const space = bytes.indexOf(32, start);
    const length = Number(bytes.subarray(start, space).toString());
    if (space < 0 || !Number.isInteger(length) || length <= space - start) break;
    const line = bytes.subarray(space + 1, start + length - 1).toString("utf8");
    const equals = line.indexOf("=");
    const value = line.slice(equals + 1);
    const key = line.slice(0, equals);
    if (key === "path") result.path = value;
    else if (key === "linkpath") result.link = value;
    else if (key === "size") result.size = Number(value);
    start += length;
  }
  return result;
}
