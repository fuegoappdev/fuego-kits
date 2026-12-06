import { describe, expect, it } from "vitest";
import { canRequest, type ExportDoc, newExportDoc, STALE_MS, taskId } from "../src/requests.js";

const H = 3600_000;
const now = Date.UTC(2026, 11, 6, 12);
const doc = (over: Partial<ExportDoc>): ExportDoc => ({ uid: "u1", status: "done", requestedBy: "user", createdAt: now - 48 * H, ...over });

describe("canRequest", () => {
    it("allows a first export", () => {
        expect(canRequest([], now, 24)).toEqual({ ok: true });
    });
    it("refuses while an export of the user is pending or running", () => {
        expect(canRequest([{ id: "e1", ...doc({ status: "pending", createdAt: now - 60_000 }) }], now, 0)).toEqual({ ok: false, code: "already-exists", exportId: "e1" });
        expect(canRequest([{ id: "e2", ...doc({ status: "running", createdAt: now - 2 * H, startedAt: now - 60_000 }) }], now, 0)).toMatchObject({ code: "already-exists", exportId: "e2" });
    });
    it("does not let a stale export block the user", () => {
        expect(canRequest([{ id: "e1", ...doc({ status: "running", createdAt: now - 2 * H, startedAt: now - STALE_MS - 1 }) }], now, 1)).toEqual({ ok: true });
    });
    it("refuses inside MIN_INTERVAL_HOURS of the last started export, with the time to wait", () => {
        const r = canRequest([{ id: "a", ...doc({ createdAt: now - 30 * H }) }, { id: "b", ...doc({ createdAt: now - 20 * H, status: "error" }) }], now, 24);
        expect(r).toEqual({ ok: false, code: "resource-exhausted", retryAfterSeconds: 4 * 3600 });
        expect(canRequest([{ id: "a", ...doc({ createdAt: now - 25 * H }) }], now, 24)).toEqual({ ok: true });
    });
});

describe("newExportDoc", () => {
    it("starts pending with the requester", () => {
        expect(newExportDoc("u1", "user", now)).toEqual({ uid: "u1", status: "pending", requestedBy: "user", createdAt: now });
    });
});

describe("taskId", () => {
    it("is stable and a valid Cloud Tasks id for any document id", () => {
        expect(taskId("abc")).toBe(taskId("abc"));
        expect(taskId("abc")).not.toBe(taskId("abd"));
        expect(taskId("weird id/é")).toMatch(/^[A-Za-z0-9_-]{1,500}$/);
    });
});
