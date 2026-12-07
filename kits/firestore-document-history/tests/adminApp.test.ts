// The handler writes through the Admin SDK's default app, also when another
// function of the same codebase has started a named app before it.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => {
    const defaultApp = { name: "[DEFAULT]" };
    return {
        defaultApp,
        apps: [] as Array<{ name: string }>,
        initializeApp: vi.fn(() => defaultApp),
        firestoreApps: [] as unknown[],
        create: vi.fn(async () => undefined),
    };
});

vi.mock("firebase-admin/app", () => ({
    getApps: () => admin.apps,
    initializeApp: admin.initializeApp,
}));
vi.mock("firebase-admin/firestore", () => ({
    getFirestore: (app: unknown) => {
        admin.firestoreApps.push(app);
        return { doc: () => ({ create: admin.create }) };
    },
}));

const { recordDocumentChange } = await import("../src/index.js");

const env = {
    COLLECTION_PATH: "users",
    DATABASE: "(default)",
    HISTORY_LOCATION: "subcollection",
    HISTORY_NAME: "_history",
    STORE: "after",
    IGNORE_FIELDS: "",
    RETENTION_DAYS: "0",
};
const snap = (data?: Record<string, unknown>) => ({ exists: data !== undefined, data: () => data });
const event = {
    id: "e1",
    time: "2026-12-06T10:00:00Z",
    document: "users/u1",
    authType: "unknown",
    data: { before: snap(), after: snap({ a: 1 }) },
};

describe("the Admin SDK's default app", () => {
    beforeAll(() => {
        Object.assign(process.env, env);
    });
    afterAll(() => {
        for (const name of Object.keys(env)) delete process.env[name];
    });
    beforeEach(() => {
        admin.initializeApp.mockClear();
        admin.create.mockClear();
        admin.firestoreApps = [];
    });

    it("is started and used when only a named app exists", async () => {
        admin.apps = [{ name: "other" }];
        await recordDocumentChange.run(event as never);
        expect(admin.initializeApp).toHaveBeenCalledTimes(1);
        expect(admin.initializeApp).toHaveBeenCalledWith();
        expect(admin.firestoreApps).toEqual([admin.defaultApp]);
        expect(admin.create).toHaveBeenCalledTimes(1);
    });

    it("is used, not started again, when it exists", async () => {
        const other = { name: "other" };
        admin.apps = [other, admin.defaultApp];
        await recordDocumentChange.run(event as never);
        expect(admin.initializeApp).not.toHaveBeenCalled();
        expect(admin.firestoreApps).toEqual([admin.defaultApp]);
    });
});
