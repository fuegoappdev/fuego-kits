// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside a handler, never at module load (the deploy and
// the catalog load this module with an empty environment).
import { defineBoolean, defineList, defineString, multiSelect, select } from "firebase-functions/params";

export const FIELD_OPTIONS = ["email", "displayName", "photoURL", "phoneNumber", "emailVerified", "providerIds", "createdAt"] as const;
export type UserField = (typeof FIELD_OPTIONS)[number];

export const ON_EXISTING_OPTIONS = ["merge-missing", "skip"] as const;
export type OnExisting = (typeof ON_EXISTING_OPTIONS)[number];

export const ON_DELETE_OPTIONS = ["keep", "delete", "mark"] as const;
export type OnDelete = (typeof ON_DELETE_OPTIONS)[number];

/** Keys the kit writes itself: EXTRA_FIELDS may not name them. */
export const RESERVED_KEYS = ["uid"] as const;

export const USERS_COLLECTION = defineString("USERS_COLLECTION", {
    label: "Users collection",
    description: "The collection that holds one document per user, named by the user's uid. A nested collection works too (`tenants/acme/users`).",
    default: "users",
});

export const DATABASE = defineString("DATABASE", {
    label: "Firestore database",
    description: "The id of the Firestore database that holds the collection.",
    default: "(default)",
});

export const FIELDS = defineList("FIELDS", {
    label: "Fields to copy",
    description: "What the document gets from the account. `uid` is always written. A value the account does not have is left out, never written as null.",
    default: ["email", "displayName", "photoURL", "createdAt"],
    input: multiSelect({
        Email: "email",
        "Display name": "displayName",
        "Photo URL": "photoURL",
        "Phone number": "phoneNumber",
        "Email verified": "emailVerified",
        "Sign-in providers": "providerIds",
        "Creation time": "createdAt",
    }),
});

export const EXTRA_FIELDS = defineString("EXTRA_FIELDS", {
    label: "Extra fields",
    description: 'A JSON object of fixed values added to every new document, for example `{"role":"user"}`. The account\'s fields win over a key with the same name; `uid` cannot be set. Empty: none.',
    default: "",
});

export const ON_EXISTING = defineString("ON_EXISTING", {
    label: "When the document already exists",
    description: "Merge missing adds only the fields the document lacks, so what your app wrote first always wins. Skip leaves the document as it is.",
    default: "merge-missing",
    input: select({ "Merge missing fields": "merge-missing", Skip: "skip" }),
});

export const ON_DELETE = defineString("ON_DELETE", {
    label: "When the account is deleted",
    description: "Keep leaves the document, Delete deletes it, Mark sets `deletedAt` on it. Leave Keep if the Delete User Data kit already removes the user's data.",
    default: "keep",
    input: select({ Keep: "keep", Delete: "delete", "Mark with deletedAt": "mark" }),
});

export const BACKFILL = defineBoolean("BACKFILL", {
    label: "Create documents for existing users",
    description: "After the first install, create the documents of the accounts that already exist (one read per account, one write per missing document).",
    default: false,
});

export interface Config {
    usersCollection: string;
    fields: UserField[];
    extraFields: Record<string, unknown>;
    onExisting: OnExisting;
    onDelete: OnDelete;
    backfill: boolean;
}

/** Parses EXTRA_FIELDS: empty → {}; anything but a JSON object, or a reserved key, throws. */
export function parseExtraFields(text: string): Record<string, unknown> {
    if (text.trim() === "") {
        return {};
    }
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error("EXTRA_FIELDS is not a JSON object");
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("EXTRA_FIELDS is not a JSON object");
    }
    for (const key of RESERVED_KEYS) {
        if (key in value) {
            throw new Error(`EXTRA_FIELDS uses the reserved key ${JSON.stringify(key)}`);
        }
    }
    return value as Record<string, unknown>;
}

function pick<T extends string>(value: string, options: readonly T[], fallback: T): T {
    const v = value.trim().toLowerCase();
    return (options as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** Builds the configuration; a malformed collection path or EXTRA_FIELDS throws. */
export function configFromValues(v: {
    usersCollection: string;
    fields: string[];
    extraFields: string;
    onExisting: string;
    onDelete: string;
    backfill: boolean;
}): Config {
    const usersCollection = v.usersCollection.trim().replace(/^\/+|\/+$/g, "");
    const segments = usersCollection.split("/");
    if (usersCollection === "" || segments.length % 2 === 0 || segments.some((s) => s === "")) {
        throw new Error(`USERS_COLLECTION is not a collection path: ${JSON.stringify(v.usersCollection)}`);
    }
    const fields = v.fields.map((f) => f.trim()).filter((f): f is UserField => (FIELD_OPTIONS as readonly string[]).includes(f));
    return {
        usersCollection,
        fields,
        extraFields: parseExtraFields(v.extraFields),
        onExisting: pick(v.onExisting, ON_EXISTING_OPTIONS, "merge-missing"),
        onDelete: pick(v.onDelete, ON_DELETE_OPTIONS, "keep"),
        backfill: v.backfill,
    };
}

/**
 * Reads a list param. `firebase deploy` hands it to the function as JSON,
 * which `value()` parses; the Functions emulator (firebase-tools 15.34.1)
 * passes the `.env` text as written (`email,createdAt`), on which `value()`
 * throws. Same workaround as the firestore-webhook kit (a `_common` candidate).
 */
export function listValue(param: { name: string; value(): string[] }, env: NodeJS.ProcessEnv = process.env): string[] {
    try {
        return param.value();
    } catch {
        const raw = env[param.name] ?? "";
        return raw.trim() === "" ? [] : raw.split(",");
    }
}

let cached: { key: string; config: Config } | undefined;

/** The configuration of a run, parsed once per instance. Call it inside a handler. */
export function configFromParams(): Config {
    const values = {
        usersCollection: USERS_COLLECTION.value(),
        fields: listValue(FIELDS),
        extraFields: EXTRA_FIELDS.value(),
        onExisting: ON_EXISTING.value(),
        onDelete: ON_DELETE.value(),
        backfill: BACKFILL.value(),
    };
    const key = JSON.stringify(values);
    if (cached?.key !== key) {
        cached = { key, config: configFromValues(values) };
    }
    return cached.config;
}
