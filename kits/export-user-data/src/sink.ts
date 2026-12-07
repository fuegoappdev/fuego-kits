// Where an export is written: a folder of objects, or one zip object, in the
// output bucket. Both stream: no file and no archive is ever held whole in
// memory, and the zip sink reads one source at a time.
import { PassThrough, Readable, Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { safeName } from "./paths.js";

/** The part of a Cloud Storage file the kit uses (injected, so tests need no SDK). */
export interface FileLike {
    name: string;
    createWriteStream(options?: { resumable?: boolean; contentType?: string; metadata?: Record<string, unknown> }): Writable;
    createReadStream(): Readable;
    copy(destination: FileLike): Promise<unknown>;
    delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
}

/** The part of a Cloud Storage bucket the kit uses. */
export interface BucketLike {
    name: string;
    file(name: string): FileLike;
    getFiles(query: { prefix?: string; autoPaginate?: boolean; maxResults?: number; pageToken?: string }): Promise<
        [Array<FileLike & { metadata?: { size?: string | number } }>, { pageToken?: string } | null | undefined, ...unknown[]]
    >;
}

export interface ExportedFile {
    path: string;
    bytes: number;
}

/** A Storage object to put into the export. */
export interface SourceObject {
    bucket: BucketLike;
    name: string;
    size: number;
}

export interface ExportSink {
    /** Where the export lives in the output bucket: a folder (ending in `/`) or a `.zip` object. */
    readonly storagePath: string;
    /** Every file written so far, in order. */
    readonly files: readonly ExportedFile[];
    /** Writes one file; returns its size in bytes. */
    put(name: string, data: string | Buffer | Readable): Promise<number>;
    /** Puts a Storage object into the export (a server-side copy where the sink can). */
    copy(source: SourceObject, name: string): Promise<number>;
    /** Ends the export. Nothing may be written after it. */
    close(): Promise<void>;
}

function counter(): { stream: Transform; bytes: () => number } {
    let n = 0;
    const stream = new Transform({
        transform(chunk: Buffer, _enc, done) {
            n += chunk.length;
            done(null, chunk);
        },
    });
    return { stream, bytes: () => n };
}

function toReadable(data: string | Buffer | Readable): Readable {
    if (typeof data === "string" || Buffer.isBuffer(data)) {
        return Readable.from([Buffer.from(data)]);
    }
    return data;
}

function contentTypeOf(name: string): string {
    if (name.endsWith(".json")) return "application/json";
    if (name.endsWith(".ndjson")) return "application/x-ndjson";
    return "application/octet-stream";
}

/** Each file is its own object under `<base>/`; Storage objects are copied server-side. */
export class FolderSink implements ExportSink {
    readonly storagePath: string;
    readonly files: ExportedFile[] = [];
    private closed = false;

    constructor(
        private readonly bucket: BucketLike,
        base: string,
    ) {
        this.storagePath = `${base.replace(/\/+$/, "")}/`;
    }

    private target(name: string): { path: string; file: FileLike } {
        if (this.closed) throw new Error("the export is closed");
        const path = safeName(name);
        return { path, file: this.bucket.file(`${this.storagePath}${path}`) };
    }

    async put(name: string, data: string | Buffer | Readable): Promise<number> {
        const { path, file } = this.target(name);
        const count = counter();
        await pipeline(toReadable(data), count.stream, file.createWriteStream({ resumable: false, contentType: contentTypeOf(path) }));
        this.files.push({ path, bytes: count.bytes() });
        return count.bytes();
    }

    async copy(source: SourceObject, name: string): Promise<number> {
        const { path, file } = this.target(name);
        await source.bucket.file(source.name).copy(file);
        this.files.push({ path, bytes: source.size });
        return source.size;
    }

    async close(): Promise<void> {
        this.closed = true;
    }
}

/** The part of an `archiver` zip archive the sink uses. */
export interface ArchiveLike {
    append(source: Readable, data: { name: string }): unknown;
    finalize(): Promise<void> | void;
    pipe(destination: Writable): unknown;
    on(event: "entry", listener: () => void): unknown;
    on(event: "error" | "warning", listener: (err: Error) => void): unknown;
    off(event: "entry", listener: () => void): unknown;
}

/**
 * One `.zip` object, streamed: the archive is piped into the object's write
 * stream as it is built, and each entry is appended only once the previous
 * one is fully read, so one source stream is open at a time.
 */
export class ZipSink implements ExportSink {
    readonly storagePath: string;
    readonly files: ExportedFile[] = [];
    private archive: ArchiveLike | null = null;
    private written: Promise<void> | null = null;
    private failure: Error | null = null;
    private failed: Promise<never>;
    private fail: (err: Error) => void = () => {};
    private closed = false;

    constructor(
        private readonly bucket: BucketLike,
        objectName: string,
        private readonly newArchive: () => ArchiveLike,
    ) {
        this.storagePath = objectName;
        this.failed = new Promise<never>((_, reject) => {
            this.fail = (err) => {
                if (!this.failure) {
                    this.failure = err;
                    reject(err);
                }
            };
        });
        this.failed.catch(() => {});
    }

    private open(): ArchiveLike {
        if (this.closed) throw new Error("the export is closed");
        if (this.failure) throw this.failure;
        if (this.archive) return this.archive;
        const archive = this.newArchive();
        // Resumable (the default for large objects) but in one chunk: no chunkSize.
        const out = this.bucket.file(this.storagePath).createWriteStream({ contentType: "application/zip" });
        this.written = new Promise<void>((resolve, reject) => {
            out.on("finish", resolve);
            out.on("error", reject);
        });
        this.written.catch((err: Error) => this.fail(err));
        archive.on("error", (err: Error) => this.fail(err));
        archive.on("warning", (err: Error) => this.fail(err));
        archive.pipe(out);
        this.archive = archive;
        return archive;
    }

    private async append(name: string, source: Readable): Promise<number> {
        const archive = this.open();
        const path = safeName(name);
        const count = counter();
        const done = new Promise<void>((resolve) => {
            const onEntry = () => {
                archive.off("entry", onEntry);
                resolve();
            };
            archive.on("entry", onEntry);
        });
        source.on("error", (err) => this.fail(err));
        const counted = source.pipe(count.stream).pipe(new PassThrough());
        archive.append(counted, { name: path });
        await Promise.race([done, this.failed]);
        this.files.push({ path, bytes: count.bytes() });
        return count.bytes();
    }

    put(name: string, data: string | Buffer | Readable): Promise<number> {
        return this.append(name, toReadable(data));
    }

    copy(source: SourceObject, name: string): Promise<number> {
        return this.append(name, source.bucket.file(source.name).createReadStream());
    }

    async close(): Promise<void> {
        const archive = this.open();
        this.closed = true;
        await Promise.race([Promise.resolve(archive.finalize()), this.failed]);
        // Done only when the object is written, not when the archive is.
        await Promise.race([this.written, this.failed]);
    }
}
