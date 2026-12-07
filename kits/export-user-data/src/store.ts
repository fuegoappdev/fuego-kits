// The status documents in Firestore. Times are Timestamps there (readable
// from the console and from clients) and milliseconds in the kit.
import type { Firestore } from "firebase-admin/firestore";
import type { StatusStore } from "./lib.js";
import type { ExportDoc } from "./requests.js";

const TIMES = new Set(["createdAt", "startedAt", "finishedAt", "expiresAt"]);

interface FirestoreModule {
    Timestamp: { fromMillis(ms: number): unknown };
    FieldValue: { delete(): unknown };
}

function fromStored(data: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
        const ts = value as { toMillis?: () => number } | null;
        out[key] = TIMES.has(key) && ts && typeof ts.toMillis === "function" ? ts.toMillis() : value;
    }
    return out;
}

export function firestoreStatusStore(db: Firestore, collection: string, sdk: FirestoreModule): StatusStore {
    const col = db.collection(collection);
    const toStored = (fields: Record<string, unknown>, merge: boolean): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(fields)) {
            if (value === undefined) {
                if (merge) out[key] = sdk.FieldValue.delete();
            } else {
                out[key] = TIMES.has(key) && typeof value === "number" ? sdk.Timestamp.fromMillis(value) : value;
            }
        }
        return out;
    };
    return {
        createForUser: (uid, decide) =>
            db.runTransaction(async (tx) => {
                // An equality filter alone: served by the automatic single-field index.
                const snap = await tx.get(col.where("uid", "==", uid));
                const existing = snap.docs.map((d) => ({ id: d.id, ...(fromStored(d.data()) as unknown as ExportDoc) }));
                const doc = decide(existing);
                const ref = col.doc();
                tx.create(ref, toStored(doc as unknown as Record<string, unknown>, false));
                return ref.id;
            }),
        update: (id, decide) =>
            db.runTransaction(async (tx) => {
                const ref = col.doc(id);
                const snap = await tx.get(ref);
                const change = decide(snap.exists ? fromStored(snap.data() ?? {}) : null);
                if (!change) return false;
                tx.set(ref, toStored(change as Record<string, unknown>, true), { merge: true });
                return true;
            }),
        set: async (id, fields) => {
            await col.doc(id).set(toStored(fields as Record<string, unknown>, true), { merge: true });
        },
        expired: async (now, limit) => {
            const snap = await col.where("expiresAt", "<=", sdk.Timestamp.fromMillis(now)).limit(limit).get();
            return snap.docs.map((d) => ({ id: d.id, ...(fromStored(d.data()) as unknown as ExportDoc) }));
        },
    };
}
