// Cloud Storage: every object at or under each configured path, as
// `storage/<bucket>/<object>`. The export's own output is never included.
import type { BucketLike } from "../sink.js";
import { parseStoragePath } from "../paths.js";
import { ExportError, type SourceContext } from "./types.js";

export interface StorageLike {
    /** The bucket named, or the default bucket for null. */
    bucket(name: string | null): BucketLike;
}

export interface StorageSourceConfig {
    paths: string[];
    /** The output bucket's name and prefix: objects there are never exported. */
    outputBucket: string;
    outputPrefix: string;
}

const LIST_PAGE = 1000;

export async function exportStorage(ctx: SourceContext, config: StorageSourceConfig, storage: StorageLike): Promise<void> {
    const seen = new Set<string>();
    const excluded = `${config.outputPrefix.replace(/\/+$/, "")}/`;
    for (const template of config.paths) {
        let target: { bucket: string | null; path: string };
        try {
            target = parseStoragePath(template, ctx.uid);
        } catch (err) {
            throw new ExportError("invalid-settings", `STORAGE_PATHS: ${(err as Error).message}`);
        }
        const bucket = storage.bucket(target.bucket);
        let found = 0;
        let pageToken: string | undefined;
        do {
            const [files, next] = await bucket.getFiles({ prefix: target.path, autoPaginate: false, maxResults: LIST_PAGE, ...(pageToken ? { pageToken } : {}) });
            for (const file of files) {
                // `media/u1` is the object itself or a folder: never `media/u10`.
                if (file.name !== target.path && !file.name.startsWith(`${target.path}/`)) continue;
                if (bucket.name === config.outputBucket && file.name.startsWith(excluded)) continue;
                if (file.name.endsWith("/")) continue; // folder placeholder
                const key = `${bucket.name}/${file.name}`;
                found++;
                if (seen.has(key)) continue; // listed by an earlier path
                seen.add(key);
                await ctx.sink.copy({ bucket, name: file.name, size: Number(file.metadata?.size ?? 0) }, `storage/${key}`);
            }
            pageToken = next?.pageToken;
        } while (pageToken);
        if (found === 0) {
            ctx.notes.push({ source: "storage", path: `${bucket.name}/${target.path}`, note: "missing" });
        }
    }
}
