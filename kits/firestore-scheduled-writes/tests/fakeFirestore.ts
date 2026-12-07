// A small in-memory Firestore with the shape lib.ts uses: one collection
// query (where <=, orderBy, startAfter, limit), transactions whose writes
// apply at the end, and field value sentinels. Enough to test the delivery
// rules; the emulator test checks the same code against the real API.
import type { Db, DocRef, DocSnap, Fields, Query, Tx } from "../src/lib.js";

type Data = Record<string, unknown>;
const DELETE = Symbol("delete");
const SERVER = Symbol("server");

export interface Ts {
    toMillis(): number;
}
export const ts = (ms: number): Ts => ({ toMillis: () => ms });

export class FirestoreError extends Error {
    constructor(
        public code: number,
        message: string,
    ) {
        super(message);
    }
}

export class FakeFirestore implements Db {
    docs = new Map<string, Data>();
    /** Called with a target path before a transaction writes it; may throw. */
    onWrite: (path: string) => void = () => {};
    /** Called at the start of every transaction, with the transaction count. */
    onTransaction: (n: number) => void = () => {};
    transactions = 0;
    queries = 0;

    constructor(public serverNow: () => number) {}

    fields: Fields = {
        delete: () => DELETE,
        serverTimestamp: () => SERVER,
        timestamp: (ms: number) => ts(ms),
    };

    doc(path: string): DocRef {
        const segments = path.split("/");
        return { path, id: segments[segments.length - 1] };
    }

    collection(path: string): Query {
        return new FakeQuery(this, path, undefined, undefined, Infinity);
    }

    snap(path: string): DocSnap {
        const data = this.docs.get(path);
        const ref = this.doc(path);
        return { id: ref.id, ref, exists: data !== undefined, data: () => (data ? { ...data } : undefined) };
    }

    private resolve(data: Data): Data {
        const out: Data = {};
        for (const [k, v] of Object.entries(data)) out[k] = v === SERVER ? ts(this.serverNow()) : v;
        return out;
    }

    private apply(data: Data | undefined, patch: Data): Data {
        const out: Data = { ...(data ?? {}) };
        for (const [k, v] of Object.entries(this.resolve(patch))) {
            if (v === DELETE) delete out[k];
            else out[k] = v;
        }
        return out;
    }

    /** Bumped on every write of a path: a transaction whose reads changed is run again, as Firestore does. */
    versions = new Map<string, number>();

    async runTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
        for (let attempt = 0; ; attempt++) {
            const outcome = await this.attempt(fn);
            if (outcome.done) return outcome.result as T;
            if (attempt >= 5) throw new FirestoreError(10, "transaction contention");
        }
    }

    private async attempt<T>(fn: (tx: Tx) => Promise<T>): Promise<{ done: boolean; result?: T }> {
        this.transactions++;
        this.onTransaction(this.transactions);
        const read = new Map<string, number>();
        const writes: Array<() => void> = [];
        const self = this;
        const touched = new Set<string>();
        const check = (path: string) => {
            touched.add(path);
        };
        const tx: Tx = {
            get: async (ref) => {
                if (writes.length) throw new Error("reads must come before writes");
                read.set(ref.path, self.versions.get(ref.path) ?? 0);
                return self.snap(ref.path);
            },
            set(ref, data, options) {
                check(ref.path);
                writes.push(() => self.docs.set(ref.path, options?.merge ? self.apply(self.docs.get(ref.path), data) : self.apply(undefined, data)));
                return tx;
            },
            update(ref, data) {
                check(ref.path);
                writes.push(() => {
                    if (!self.docs.has(ref.path)) throw new FirestoreError(5, `no document to update: ${ref.path}`);
                    self.docs.set(ref.path, self.apply(self.docs.get(ref.path), data));
                });
                return tx;
            },
            create(ref, data) {
                check(ref.path);
                writes.push(() => {
                    if (self.docs.has(ref.path)) throw new FirestoreError(6, `already exists: ${ref.path}`);
                    self.docs.set(ref.path, self.apply(undefined, data));
                });
                return tx;
            },
            delete(ref) {
                check(ref.path);
                writes.push(() => self.docs.delete(ref.path));
                return tx;
            },
        };
        const result = await fn(tx);
        for (const [path, version] of read) if ((this.versions.get(path) ?? 0) !== version) return { done: false };
        for (const path of touched) if (!path.startsWith("queue/")) this.onWrite(path);
        const before = new Map(this.docs);
        try {
            for (const w of writes) w();
        } catch (e) {
            this.docs = before;
            throw e;
        }
        for (const path of touched) this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
        return { done: true, result };
    }
}

class FakeQuery implements Query {
    constructor(
        private db: FakeFirestore,
        private path: string,
        private before: number | undefined,
        private after: { t: number; id: string } | undefined,
        private max: number,
    ) {}

    where(_field: string, _op: "<=", value: unknown): Query {
        return new FakeQuery(this.db, this.path, (value as Ts).toMillis(), this.after, this.max);
    }
    orderBy(): Query {
        return this;
    }
    startAfter(snap: DocSnap): Query {
        const t = (snap.data()!.deliverTime as Ts).toMillis();
        return new FakeQuery(this.db, this.path, this.before, { t, id: snap.id }, this.max);
    }
    limit(n: number): Query {
        return new FakeQuery(this.db, this.path, this.before, this.after, n);
    }
    async get(): Promise<{ docs: DocSnap[] }> {
        this.db.queries++;
        const prefix = `${this.path}/`;
        const rows = [...this.db.docs.entries()]
            .filter(([p, d]) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/") && typeof (d.deliverTime as Ts | undefined)?.toMillis === "function")
            .map(([p, d]) => ({ p, t: (d.deliverTime as Ts).toMillis(), id: p.slice(prefix.length) }))
            .filter((r) => this.before === undefined || r.t <= this.before)
            .sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .filter((r) => !this.after || r.t > this.after.t || (r.t === this.after.t && r.id > this.after.id))
            .slice(0, this.max);
        return { docs: rows.map((r) => this.db.snap(r.p)) };
    }
}
