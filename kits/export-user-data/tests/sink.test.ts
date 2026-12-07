import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import archiver from "archiver";
import { describe, expect, it } from "vitest";
import { type ArchiveLike, FolderSink, ZipSink } from "../src/sink.js";
import { FakeBucket, unzip } from "./fakes.js";

const newZip = () => archiver("zip", { zlib: { level: 6 } }) as unknown as ArchiveLike;

describe("FolderSink", () => {
    it("writes each file under the export folder with sanitised names", async () => {
        const out = new FakeBucket("out");
        const sink = new FolderSink(out, "user-exports/u1/e1");
        expect(await sink.put("auth.json", '{"uid":"u1"}')).toBe(12);
        await sink.put("firestore/../evil.json", Readable.from([Buffer.from("a"), Buffer.from("bc")]));
        await sink.close();
        expect(sink.storagePath).toBe("user-exports/u1/e1/");
        expect([...out.objects.keys()].sort()).toEqual(["user-exports/u1/e1/auth.json", "user-exports/u1/e1/firestore/_../evil.json"]);
        expect(sink.files).toEqual([
            { path: "auth.json", bytes: 12 },
            { path: "firestore/_../evil.json", bytes: 3 },
        ]);
        await expect(sink.put("late.json", "x")).rejects.toThrow(/closed/);
    });

    it("copies Storage objects server-side", async () => {
        const out = new FakeBucket("out");
        const src = new FakeBucket("src");
        src.objects.set("media/u1/a.png", Buffer.from("png!"));
        const sink = new FolderSink(out, "user-exports/u1/e1");
        expect(await sink.copy({ bucket: src, name: "media/u1/a.png", size: 4 }, "storage/src/media/u1/a.png")).toBe(4);
        expect(src.copies).toEqual(["media/u1/a.png -> user-exports/u1/e1/storage/src/media/u1/a.png"]);
        expect(out.objects.get("user-exports/u1/e1/storage/src/media/u1/a.png")?.toString()).toBe("png!");
    });
});

describe("ZipSink", () => {
    it("writes one zip object holding every file, in order", async () => {
        const out = new FakeBucket("out");
        const src = new FakeBucket("src");
        src.objects.set("media/u1/a.png", Buffer.from("png!"));
        const sink = new ZipSink(out, "user-exports/u1/e1.zip", newZip);
        await sink.put("auth.json", '{"uid":"u1"}');
        await sink.put("firestore/users/u1.json", Readable.from(['{"a":', "1}"]));
        await sink.copy({ bucket: src, name: "media/u1/a.png", size: 4 }, "storage/src/media/u1/a.png");
        await sink.put("../manifest.json", "{}");
        await sink.close();
        const entries = await unzip(out.objects.get("user-exports/u1/e1.zip")!);
        expect([...entries.keys()]).toEqual(["auth.json", "firestore/users/u1.json", "storage/src/media/u1/a.png", "_../manifest.json"]);
        expect(entries.get("firestore/users/u1.json")?.toString()).toBe('{"a":1}');
        expect(entries.get("storage/src/media/u1/a.png")?.toString()).toBe("png!");
        expect(sink.files.map((f) => f.bytes)).toEqual([12, 7, 4, 2]);
    });

    it("fails when a source cannot be read", async () => {
        const out = new FakeBucket("out");
        const src = new FakeBucket("src");
        const sink = new ZipSink(out, "x.zip", newZip);
        await expect(sink.copy({ bucket: src, name: "missing", size: 1 }, "storage/missing")).rejects.toThrow(/No such object/);
    });

    it("streams: 64 MiB in, the source never runs far ahead of the object write", async () => {
        let written = 0;
        const bucket = {
            name: "out",
            file: (name: string) => ({
                name,
                createWriteStream: () =>
                    new Writable({
                        write(chunk: Buffer, _e, done) {
                            written += chunk.length;
                            done();
                        },
                    }),
                createReadStream: () => Readable.from([]),
                copy: async () => {},
                delete: async () => {},
            }),
            getFiles: async () => [[], null] as never,
        };
        const sink = new ZipSink(bucket, "big.zip", newZip);
        const total = 64 * 1024 * 1024;
        const chunk = 1024 * 1024;
        let sent = 0;
        let lead = 0; // how far reading runs ahead of the object write
        const source = new Readable({
            read() {
                if (sent >= total) return this.push(null);
                sent += chunk;
                lead = Math.max(lead, sent - written);
                this.push(randomBytes(chunk));
            },
        });
        await sink.put("big.bin", source);
        await sink.close();
        expect(sink.files[0]?.bytes).toBe(total);
        expect(written).toBeGreaterThan(total); // random data does not compress
        expect(lead).toBeLessThan(8 * 1024 * 1024);
    }, 60_000);
});
