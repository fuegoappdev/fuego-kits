// The handlers work on the Admin SDK's default app, started on their first run,
// also when another function of the same codebase has started a named app before them.
import { beforeEach, describe, expect, it, vi } from "vitest";

type App = { name: string };

const admin = vi.hoisted(() => ({
    apps: [] as Array<{ name: string }>,
    started: { name: "[DEFAULT]" },
    initializeApp: vi.fn(),
    firestoreApps: [] as Array<{ name: string }>,
    authApps: [] as Array<{ name: string }>,
    functionsApps: [] as Array<{ name: string }>,
}));

vi.mock("firebase-admin/app", () => ({
    getApps: () => admin.apps,
    initializeApp: admin.initializeApp,
}));
vi.mock("firebase-admin/firestore", () => ({
    FieldValue: { serverTimestamp: () => "now" },
    Timestamp: { fromDate: (d: Date) => d },
    getFirestore: (app: App) => {
        admin.firestoreApps.push(app);
        return {
            doc: (path: string) => ({ path, create: async () => undefined }),
            getAll: async () => [],
            batch: () => ({ create: () => undefined, commit: async () => undefined }),
        };
    },
}));
vi.mock("firebase-admin/auth", () => ({
    getAuth: (app: App) => {
        admin.authApps.push(app);
        return { listUsers: async () => ({ users: [] }) };
    },
}));
vi.mock("firebase-admin/functions", () => ({
    getFunctions: (app: App) => {
        admin.functionsApps.push(app);
        return { taskQueue: () => ({ enqueue: async () => undefined }) };
    },
}));
vi.mock("../src/config.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/config.js")>()),
    DATABASE: { value: () => "(default)" },
    configFromParams: () => ({
        usersCollection: "users",
        fields: ["email"],
        extraFields: {},
        onExisting: "merge-missing",
        onDelete: "keep",
        backfill: true,
    }),
}));

const { backfillUsers, onUserCreatedDoc } = await import("../src/index.js");

const created = () => onUserCreatedDoc.run({ id: "e1", data: { uid: "u1", email: "a@b.c" } } as never);
const backfill = () => backfillUsers.run({ id: "t1", data: { runId: "r1", page: 0, cursor: null } } as never);

describe("the Admin SDK's default app", () => {
    beforeEach(() => {
        admin.initializeApp.mockReset();
        admin.initializeApp.mockImplementation(() => {
            admin.apps.push(admin.started);
            return admin.started;
        });
        admin.firestoreApps = [];
        admin.authApps = [];
        admin.functionsApps = [];
    });

    it("is started and used when only a named app exists", async () => {
        admin.apps = [{ name: "other" }];
        await created();
        expect(admin.initializeApp).toHaveBeenCalledTimes(1);
        expect(admin.initializeApp).toHaveBeenCalledWith();
        expect(admin.firestoreApps).toEqual([admin.started]);
    });

    it("is used, not started again, when it comes after a named app", async () => {
        const named = { name: "other" };
        const defaultApp = { name: "[DEFAULT]" };
        admin.apps = [named, defaultApp];
        await created();
        await backfill();
        expect(admin.initializeApp).not.toHaveBeenCalled();
        expect(admin.firestoreApps.length).toBeGreaterThan(0);
        expect(admin.firestoreApps.every((app) => app === defaultApp)).toBe(true);
        expect(admin.authApps).toEqual([defaultApp]);
        expect(admin.functionsApps).toEqual([defaultApp]);
    });
});
