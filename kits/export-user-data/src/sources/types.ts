// What every source gets and gives back.
import type { ExportSink } from "../sink.js";

export type SourceName = "auth" | "firestore" | "database" | "storage";

/** Something configured that holds nothing for this user: written to the manifest, never an error. */
export interface Note {
    source: SourceName;
    path: string;
    note: "missing" | "empty";
}

export interface SourceContext {
    uid: string;
    sink: ExportSink;
    notes: Note[];
}

/** A failure with a short code safe to store in the status document. */
export class ExportError extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message);
    }
}
