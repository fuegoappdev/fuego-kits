// Firestore: documents as `firestore/<path>.json`, collections and queries as
// NDJSON, one document per line, paged by 500. Subcollections are not followed.
import { Readable } from "node:stream";
import { toPlainJSON } from "../../../_common/src/firestore-json.js";
import { expandUid, firestoreKind, normalizeFirestorePath, parseQuery } from "../paths.js";
import { ExportError, type SourceContext } from "./types.js";

export interface DocSnapLike {
    id: string;
    exists: boolean;
    ref: { path: string };
    data(): Record<string, unknown> | undefined;
}

export interface QueryLike {
    where(field: string, op: "==", value: unknown): QueryLike;
    orderBy(field: unknown): QueryLike;
    startAfter(snapshot: DocSnapLike): QueryLike;
    limit(n: number): QueryLike;
    get(): Promise<{ docs: DocSnapLike[] }>;
}

export interface FirestoreLike {
    doc(path: string): { get(): Promise<DocSnapLike> };
    collection(path: string): QueryLike;
}

export interface FirestoreSourceConfig {
    paths: string[];
    queries: string[];
}

export const PAGE_SIZE = 500;

/** One line of an NDJSON file, or the content of a document's file. */
export function documentRecord(snap: DocSnapLike): string {
    return JSON.stringify({ path: snap.ref.path, data: toPlainJSON(snap.data() ?? {}) });
}

async function pages(query: QueryLike, documentId: unknown): Promise<AsyncGenerator<string> | null> {
    const ordered = query.orderBy(documentId);
    let page = (await ordered.limit(PAGE_SIZE).get()).docs;
    if (page.length === 0) {
        return null;
    }
    return (async function* () {
        for (;;) {
            for (const snap of page) {
                yield `${documentRecord(snap)}\n`;
            }
            if (page.length < PAGE_SIZE) return;
            page = (await ordered.startAfter(page[page.length - 1] as DocSnapLike).limit(PAGE_SIZE).get()).docs;
            if (page.length === 0) return;
        }
    })();
}

export async function exportFirestore(ctx: SourceContext, config: FirestoreSourceConfig, db: FirestoreLike, documentId: unknown): Promise<void> {
    for (const template of config.paths) {
        let path: string;
        let kind: "collection" | "document";
        try {
            path = normalizeFirestorePath(expandUid(template, ctx.uid));
            kind = firestoreKind(path);
        } catch (err) {
            throw new ExportError("invalid-settings", `FIRESTORE_PATHS: ${(err as Error).message}`);
        }
        if (kind === "document") {
            const snap = await db.doc(path).get();
            if (!snap.exists) {
                ctx.notes.push({ source: "firestore", path, note: "missing" });
                continue;
            }
            await ctx.sink.put(`firestore/${path}.json`, `${documentRecord(snap)}\n`);
        } else {
            const lines = await pages(db.collection(path), documentId);
            if (!lines) {
                ctx.notes.push({ source: "firestore", path, note: "empty" });
                continue;
            }
            await ctx.sink.put(`firestore/${path}.ndjson`, Readable.from(lines));
        }
    }
    for (const raw of config.queries) {
        let collection: string;
        let field: string;
        try {
            ({ collection, field } = parseQuery(expandUid(raw, ctx.uid)));
        } catch (err) {
            throw new ExportError("invalid-settings", `FIRESTORE_QUERIES: ${(err as Error).message}`);
        }
        const lines = await pages(db.collection(collection).where(field, "==", ctx.uid), documentId);
        const path = `${collection}.where-${field}`;
        if (!lines) {
            ctx.notes.push({ source: "firestore", path, note: "empty" });
            continue;
        }
        await ctx.sink.put(`firestore/${path}.ndjson`, Readable.from(lines));
    }
}
