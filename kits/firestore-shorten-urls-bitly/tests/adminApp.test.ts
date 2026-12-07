// The function starts the Admin SDK's default app on its first event, also
// when another function of the same codebase has started a named app before
// it, and starts it once.
import { beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => ({
    apps: [] as Array<{ name: string }>,
    initializeApp: vi.fn(),
    databases: [] as string[],
}));

vi.mock("firebase-admin/app", () => ({
    getApps: () => admin.apps,
    initializeApp: admin.initializeApp,
}));
vi.mock("firebase-admin/firestore", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getFirestore: (database: string) => {
        admin.databases.push(database);
        return { runTransaction: vi.fn() };
    },
}));
vi.mock("firebase-functions/logger", () => ({ logger: { log: vi.fn(), error: vi.fn() } }));

Object.assign(process.env, {
    BITLY_ACCESS_TOKEN: "token",
    COLLECTION_PATH: "urls",
    URL_FIELD_NAME: "url",
    SHORT_URL_FIELD_NAME: "shortUrl",
    DATABASE: "other-db",
    DATABASE_REGION: "nam5",
});
const { fsurlshortener } = await import("../src/index.js");

const deleted = {
    data: { before: { exists: true, data: () => ({}) }, after: { exists: false, data: () => undefined } },
} as never;

describe("the Admin SDK's default app", () => {
    beforeEach(() => {
        admin.initializeApp.mockClear();
    });

    it("is started when only a named app exists, once, on the instance's database", async () => {
        admin.apps = [{ name: "other" }];
        await fsurlshortener.run(deleted);
        await fsurlshortener.run(deleted);
        expect(admin.initializeApp).toHaveBeenCalledTimes(1);
        expect(admin.initializeApp).toHaveBeenCalledWith();
        expect(admin.databases).toEqual(["other-db"]);
    });
});
