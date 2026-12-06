// In-memory stand-ins for the SDK clients the kit injects.
import { Readable, Writable } from "node:stream";
import yauzl from "yauzl";
import type { BucketLike, FileLike } from "../src/sink.js";

export class FakeBucket implements BucketLike {
    readonly objects = new Map<string, Buffer>();
    copies: string[] = [];
    constructor(readonly name: string) {}

    file(name: string): FileLike & { metadata: { size: number } } {
        const bucket = this;
        return {
            name,
            get metadata() {
                return { size: bucket.objects.get(name)?.length ?? 0 };
            },
            createWriteStream() {
                const chunks: Buffer[] = [];
                return new Writable({
                    write(chunk: Buffer, _enc, done) {
                        chunks.push(chunk);
                        done();
                    },
                    final(done) {
                        bucket.objects.set(name, Buffer.concat(chunks));
                        done();
                    },
                });
            },
            createReadStream() {
                const data = bucket.objects.get(name);
                if (!data) {
                    const r = new Readable({ read() {} });
                    process.nextTick(() => r.destroy(Object.assign(new Error("No such object"), { code: 404 })));
                    return r;
                }
                return Readable.from([data]);
            },
            async copy(destination: FileLike) {
                const data = bucket.objects.get(name);
                if (!data) throw Object.assign(new Error("No such object"), { code: 404 });
                bucket.copies.push(`${name} -> ${destination.name}`);
                const target = (destination as unknown as { _bucket?: FakeBucket })._bucket ?? bucket;
                target.objects.set(destination.name, Buffer.from(data));
            },
            async delete() {
                bucket.objects.delete(name);
            },
            ...({ _bucket: bucket } as object),
        } as FileLike & { metadata: { size: number } };
    }

    async getFiles(query: { prefix?: string; maxResults?: number; pageToken?: string }) {
        const names = [...this.objects.keys()].filter((n) => n.startsWith(query.prefix ?? "")).sort();
        const start = query.pageToken ? Number(query.pageToken) : 0;
        const size = query.maxResults ?? 1000;
        const page = names.slice(start, start + size).map((n) => this.file(n));
        const next = start + size < names.length ? { pageToken: String(start + size) } : null;
        return [page, next] as [typeof page, typeof next];
    }
}

export class FakeStorage {
    readonly buckets = new Map<string, FakeBucket>();
    constructor(readonly defaultBucket = "default-bucket") {}
    bucket(name?: string | null): FakeBucket {
        const key = name || this.defaultBucket;
        let b = this.buckets.get(key);
        if (!b) {
            b = new FakeBucket(key);
            this.buckets.set(key, b);
        }
        return b;
    }
}

/** The entries of a zip held in memory: name → content. */
export function unzip(data: Buffer): Promise<Map<string, Buffer>> {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(data, { lazyEntries: true }, (err, zip) => {
            if (err || !zip) return reject(err);
            const out = new Map<string, Buffer>();
            zip.on("entry", (entry: yauzl.Entry) => {
                zip.openReadStream(entry, (e, stream) => {
                    if (e || !stream) return reject(e);
                    const chunks: Buffer[] = [];
                    stream.on("data", (c: Buffer) => chunks.push(c));
                    stream.on("end", () => {
                        out.set(entry.fileName, Buffer.concat(chunks));
                        zip.readEntry();
                    });
                });
            });
            zip.on("end", () => resolve(out));
            zip.on("error", reject);
            zip.readEntry();
        });
    });
}

export function memoryLog() {
    const lines: Array<{ level: string; message: string; fields: Record<string, unknown> }> = [];
    const at = (level: string) => (message: string, fields?: Record<string, unknown>) => lines.push({ level, message, fields: fields ?? {} });
    const log = {
        debug: at("debug"),
        info: at("info"),
        warn: at("warn"),
        error: at("error"),
        with: () => log,
    };
    return { lines, log };
}
