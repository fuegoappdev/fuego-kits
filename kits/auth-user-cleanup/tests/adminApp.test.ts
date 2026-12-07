// The handlers start the Admin SDK's default app on their first run, also when
// another function of the same codebase has started a named app before them.
import { beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => ({
    apps: [] as Array<{ name: string }>,
    initializeApp: vi.fn(),
    enqueue: vi.fn(async () => undefined),
}));

vi.mock("firebase-admin/app", () => ({
    getApps: () => admin.apps,
    initializeApp: admin.initializeApp,
}));
vi.mock("firebase-admin/auth", () => ({
    getAuth: () => ({ tenantManager: () => ({ authForTenant: () => ({}) }) }),
}));
vi.mock("firebase-admin/functions", () => ({
    getFunctions: () => ({ taskQueue: () => ({ enqueue: admin.enqueue }) }),
}));

const { startCleanup } = await import("../src/index.js");

describe("the Admin SDK's default app", () => {
    beforeEach(() => {
        admin.initializeApp.mockClear();
    });

    it("is started when only a named app exists", async () => {
        admin.apps = [{ name: "other" }];
        await startCleanup.run({ scheduleTime: "2026-12-06T03:00:00Z" } as never);
        expect(admin.initializeApp).toHaveBeenCalledTimes(1);
        expect(admin.initializeApp).toHaveBeenCalledWith();
    });

    it("is not started again when it exists", async () => {
        admin.apps = [{ name: "other" }, { name: "[DEFAULT]" }];
        await startCleanup.run({ scheduleTime: "2026-12-06T03:00:00Z" } as never);
        expect(admin.initializeApp).not.toHaveBeenCalled();
    });
});
