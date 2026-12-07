// An in-memory Firestore with the part of the Admin API the kit uses: doc and
// collection references, get, set (with and without merge), delete, and
// queries with == and in. Every write is recorded, in order, so a test can
// pin the exact writes a handler makes. Like Firestore, it refuses undefined
// values.
import { Timestamp } from "firebase-admin/firestore";

type Data = Record<string, unknown>;

export interface Write {
    op: "set" | "delete";
    path: string;
    data?: unknown;
    merge?: boolean;
}

const isPlainObject = (v: unknown): v is Data => typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype;

function checkNoUndefined(value: unknown, at: string): void {
    if (value === undefined) throw new Error(`Cannot use "undefined" as a Firestore value (found in field "${at}").`);
    if (Array.isArray(value)) value.forEach((v, i) => checkNoUndefined(v, `${at}.${i}`));
    else if (isPlainObject(value)) for (const [k, v] of Object.entries(value)) checkNoUndefined(v, at ? `${at}.${k}` : k);
}

function clone(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(clone);
    if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
    return value;
}

function merge(target: Data, source: Data): Data {
    const out: Data = { ...target };
    for (const [k, v] of Object.entries(source)) {
        out[k] = isPlainObject(v) && isPlainObject(out[k]) ? merge(out[k] as Data, v) : clone(v);
    }
    return out;
}

/** Plain JSON for assertions: references as "ref:<path>", timestamps as "ts:<millis>". */
export function plain(value: unknown): unknown {
    if (value instanceof FakeDocRef) return `ref:${value.path}`;
    if (value instanceof Timestamp) return `ts:${value.toMillis()}`;
    if (Array.isArray(value)) return value.map(plain);
    if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
    return value;
}

function checkId(id: unknown): string {
    if (typeof id !== "string" || id === "" || id.includes("/")) {
        throw new Error(`Value for argument "documentPath" is not a valid resource path. Path must be a non-empty string.`);
    }
    return id;
}

export class FakeFirestore {
    readonly docs = new Map<string, Data>();
    readonly writes: Write[] = [];
    /** Set to make every operation throw (a Firestore outage). */
    failWith: Error | undefined;

    collection(path: string): FakeCollectionRef {
        this.check();
        return new FakeCollectionRef(this, path);
    }

    doc(path: string): FakeDocRef {
        this.check();
        return new FakeDocRef(this, path);
    }

    /** Seeds a document without recording a write. */
    seed(path: string, data: Data): void {
        this.docs.set(path, clone(data) as Data);
    }

    /** The stored documents as plain JSON, by path. */
    dump(): Record<string, unknown> {
        return Object.fromEntries([...this.docs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, d]) => [p, plain(d)]));
    }

    /** The recorded writes as plain JSON. */
    plainWrites(): Array<{ op: string; path: string; data?: unknown; merge?: boolean }> {
        return this.writes.map((w) => ({ ...w, ...(w.data === undefined ? {} : { data: plain(w.data) }) }));
    }

    check(): void {
        if (this.failWith) throw this.failWith;
    }
}

export class FakeDocRef {
    constructor(
        readonly firestore: FakeFirestore,
        readonly path: string,
    ) {}

    get id(): string {
        return this.path.split("/").at(-1)!;
    }

    get parent(): FakeCollectionRef {
        return new FakeCollectionRef(this.firestore, this.path.split("/").slice(0, -1).join("/"));
    }

    collection(id: string): FakeCollectionRef {
        return new FakeCollectionRef(this.firestore, `${this.path}/${checkId(id)}`);
    }

    async get(): Promise<FakeDocSnapshot> {
        this.firestore.check();
        return new FakeDocSnapshot(this, this.firestore.docs.get(this.path));
    }

    async set(data: Data, options?: { merge?: boolean }): Promise<void> {
        this.firestore.check();
        checkNoUndefined(data, "");
        const mergeWrite = options?.merge === true;
        this.firestore.writes.push({ op: "set", path: this.path, data: clone(data), ...(mergeWrite ? { merge: true } : {}) });
        const before = this.firestore.docs.get(this.path);
        this.firestore.docs.set(this.path, mergeWrite && before ? merge(before, data) : (clone(data) as Data));
    }

    async delete(): Promise<void> {
        this.firestore.check();
        this.firestore.writes.push({ op: "delete", path: this.path });
        this.firestore.docs.delete(this.path);
    }
}

export class FakeDocSnapshot {
    constructor(
        readonly ref: FakeDocRef,
        private readonly stored: Data | undefined,
    ) {}

    get id(): string {
        return this.ref.id;
    }

    get exists(): boolean {
        return this.stored !== undefined;
    }

    data(): Data | undefined {
        return this.stored === undefined ? undefined : (clone(this.stored) as Data);
    }
}

type Filter = { field: string; op: "==" | "in"; value: unknown };

class FakeQuery {
    constructor(
        readonly firestore: FakeFirestore,
        readonly path: string,
        readonly filters: Filter[],
    ) {}

    where(field: string, op: "==" | "in", value: unknown): FakeQuery {
        if (op !== "==" && op !== "in") throw new Error(`fake Firestore: operator ${op} not supported`);
        return new FakeQuery(this.firestore, this.path, [...this.filters, { field, op, value }]);
    }

    async get() {
        this.firestore.check();
        const docs = [...this.firestore.docs.entries()]
            .filter(([p]) => p.startsWith(`${this.path}/`) && !p.slice(this.path.length + 1).includes("/"))
            .filter(([, d]) =>
                this.filters.every((f) => (f.op === "==" ? d[f.field] === f.value : (f.value as unknown[]).includes(d[f.field]))),
            )
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([p, d]) => new FakeDocSnapshot(new FakeDocRef(this.firestore, p), d));
        return { docs, size: docs.length, empty: docs.length === 0, forEach: (fn: (d: FakeDocSnapshot) => void) => docs.forEach(fn) };
    }
}

export class FakeCollectionRef extends FakeQuery {
    constructor(firestore: FakeFirestore, path: string) {
        super(firestore, path, []);
    }

    get id(): string {
        return this.path.split("/").at(-1)!;
    }

    get parent(): FakeDocRef | null {
        const parts = this.path.split("/");
        return parts.length > 1 ? new FakeDocRef(this.firestore, parts.slice(0, -1).join("/")) : null;
    }

    doc(id: string): FakeDocRef {
        return new FakeDocRef(this.firestore, `${this.path}/${checkId(id)}`);
    }
}
