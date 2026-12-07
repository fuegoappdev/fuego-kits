// Handlers as plain functions over injected clients: what the unit tests call.
// Importing this file has no side effect (it is the package's "./lib" export).
import type { KitLogger } from "../../_common/src/log.js";
import { enqueueNextPage, type PagePayload, type TaskQueueLike } from "../../_common/src/tasks.js";
import type { Config, OnDelete, OnExisting, UserField } from "./config.js";

/** The part of an Auth `UserRecord` the kit reads (the event carries the whole record). */
export interface UserLike {
    uid: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
    phoneNumber?: string | null;
    emailVerified?: boolean;
    providerData?: { providerId: string }[];
    metadata?: { creationTime?: string | null };
}

export interface DocRef {
    path: string;
}

/** The Firestore calls the kit makes (an adapter over firebase-admin in index.ts). */
export interface DbLike {
    doc(path: string): DocRef;
    create(ref: DocRef, data: Record<string, unknown>): Promise<void>;
    delete(ref: DocRef): Promise<void>;
    runTransaction<T>(
        fn: (tx: {
            get(ref: DocRef): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
            update(ref: DocRef, data: Record<string, unknown>): void;
        }) => Promise<T>,
    ): Promise<T>;
    getAll(refs: DocRef[]): Promise<{ exists: boolean }[]>;
    /** Creates every document in one batch; fails whole when one exists. */
    createAll(writes: { ref: DocRef; data: Record<string, unknown> }[]): Promise<void>;
}

/** Turns a date into the value Firestore stores as a timestamp. */
export type ToTimestamp = (date: Date) => unknown;

const STRING_FIELDS = ["email", "displayName", "photoURL", "phoneNumber"] as const;

/** The document of a user: `uid`, EXTRA_FIELDS, then the selected account fields (absent ones left out). */
export function userToDocument(
    user: UserLike,
    config: Pick<Config, "fields" | "extraFields">,
    toTimestamp: ToTimestamp,
): Record<string, unknown> {
    const doc: Record<string, unknown> = { uid: user.uid, ...config.extraFields };
    const wanted = new Set<UserField>(config.fields);
    for (const key of STRING_FIELDS) {
        const value = user[key];
        if (wanted.has(key) && typeof value === "string" && value !== "") {
            doc[key] = value;
        }
    }
    if (wanted.has("emailVerified") && typeof user.emailVerified === "boolean") {
        doc.emailVerified = user.emailVerified;
    }
    if (wanted.has("providerIds")) {
        doc.providerIds = (user.providerData ?? []).map((p) => p.providerId).filter((id) => typeof id === "string" && id !== "");
    }
    if (wanted.has("createdAt") && user.metadata?.creationTime) {
        const date = new Date(user.metadata.creationTime);
        if (!Number.isNaN(date.getTime())) {
            doc.createdAt = toTimestamp(date);
        }
    }
    doc.uid = user.uid;
    return doc;
}

function alreadyExists(err: unknown): boolean {
    const code = (err as { code?: unknown } | null)?.code;
    return code === 6 || code === "already-exists" || code === "ALREADY_EXISTS";
}

export type WriteResult = "created" | "merged" | "existing";

/**
 * Creates the user's document. When it exists (the app wrote it first, or the
 * event is delivered again): `skip` leaves it, `merge-missing` adds in a
 * transaction only the top-level fields it lacks, so the app's values win.
 */
export async function writeUserDocument(db: DbLike, path: string, data: Record<string, unknown>, onExisting: OnExisting): Promise<WriteResult> {
    const ref = db.doc(path);
    try {
        await db.create(ref, data);
        return "created";
    } catch (err) {
        if (!alreadyExists(err)) {
            throw err;
        }
    }
    if (onExisting === "skip") {
        return "existing";
    }
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const current = snap.data();
        if (!snap.exists || !current) {
            // Deleted between the create and the transaction: leave it deleted.
            return "existing";
        }
        const missing: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(data)) {
            if (!(key in current)) {
                missing[key] = value;
            }
        }
        if (Object.keys(missing).length === 0) {
            return "existing";
        }
        tx.update(ref, missing);
        return "merged";
    });
}

export type DeleteResult = "kept" | "deleted" | "marked" | "missing";

/** What happens to the document when the account is deleted. `deletedAt` is the value to store (a server timestamp). */
export async function handleDeleted(db: DbLike, path: string, onDelete: OnDelete, deletedAt: unknown): Promise<DeleteResult> {
    if (onDelete === "keep") {
        return "kept";
    }
    const ref = db.doc(path);
    if (onDelete === "delete") {
        await db.delete(ref);
        return "deleted";
    }
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const current = snap.data();
        if (!snap.exists || !current) {
            return "missing";
        }
        if (!("deletedAt" in current)) {
            tx.update(ref, { deletedAt });
        }
        return "marked";
    });
}

/** Where the next backfill page starts, and the totals so far. */
export interface BackfillCursor {
    pageToken: string;
    listed: number;
    existing: number;
    created: number;
}

export interface BackfillDeps {
    db: DbLike;
    auth: { listUsers(maxResults: number, pageToken?: string): Promise<{ users: UserLike[]; pageToken?: string }> };
    queue: TaskQueueLike<PagePayload<BackfillCursor>>;
    log: KitLogger;
    timestamp: ToTimestamp;
}

export const BACKFILL_PAGE_SIZE = 1000;
export const BATCH_SIZE = 500;

export interface PageResult {
    listed: number;
    existing: number;
    created: number;
}

/**
 * One page of the backfill: lists up to 1,000 accounts, reads their documents
 * with one getAll, creates the missing ones in batches of 500 and enqueues the
 * next page. A page run twice finds every document and writes nothing.
 */
export async function backfillPage(config: Config, payload: PagePayload<BackfillCursor>, deps: BackfillDeps): Promise<PageResult> {
    const log = deps.log.with({ runId: payload.runId, page: payload.page });
    const result = await deps.auth.listUsers(BACKFILL_PAGE_SIZE, payload.cursor?.pageToken);
    const users = result.users;
    const refs = users.map((u) => deps.db.doc(`${config.usersCollection}/${u.uid}`));
    const snaps = refs.length > 0 ? await deps.db.getAll(refs) : [];
    const missing: { ref: DocRef; data: Record<string, unknown> }[] = [];
    users.forEach((user, i) => {
        if (!snaps[i]?.exists) {
            missing.push({ ref: refs[i]!, data: userToDocument(user, config, deps.timestamp) });
        }
    });
    let created = 0;
    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
        const chunk = missing.slice(i, i + BATCH_SIZE);
        try {
            await deps.db.createAll(chunk);
            created += chunk.length;
        } catch (err) {
            if (!alreadyExists(err)) {
                throw err;
            }
            // A document appeared since the read (a sign-up racing the backfill): one by one.
            for (const w of chunk) {
                if ((await writeUserDocument(deps.db, w.ref.path, w.data, config.onExisting)) === "created") {
                    created++;
                }
            }
        }
    }
    const page: PageResult = { listed: users.length, existing: users.length - created, created };
    const totals: BackfillCursor = {
        pageToken: result.pageToken ?? "",
        listed: (payload.cursor?.listed ?? 0) + page.listed,
        existing: (payload.cursor?.existing ?? 0) + page.existing,
        created: (payload.cursor?.created ?? 0) + page.created,
    };
    log.info("backfill page", { ...page });
    const next = await enqueueNextPage(deps.queue, payload, result.pageToken ? totals : null);
    if (!next) {
        log.info("backfill done", { listed: totals.listed, existing: totals.existing, created: totals.created, pages: payload.page + 1 });
    }
    return page;
}
