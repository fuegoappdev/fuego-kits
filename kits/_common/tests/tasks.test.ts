import { describe, expect, it } from "vitest";
import { enqueueNextPage, firstPage, pageTaskId, queuePath, type PagePayload } from "../src/tasks.js";

function queue(fail?: { code: string }) {
    const sent: Array<{ data: PagePayload<string>; options: unknown }> = [];
    return {
        sent,
        async enqueue(data: PagePayload<string>, options?: unknown) {
            if (fail) throw Object.assign(new Error("x"), fail);
            sent.push({ data, options });
        },
    };
}

describe("queuePath", () => {
    it("uses the function's own region, then the database's, then none", () => {
        expect(queuePath("runPage", { FUNCTION_REGION: "europe-west1", DATABASE_REGION: "nam5" })).toBe("locations/europe-west1/functions/runPage");
        expect(queuePath("runPage", { DATABASE_REGION: "nam5" })).toBe("locations/us-central1/functions/runPage");
        expect(queuePath("runPage", {})).toBe("runPage");
    });
    it("refuses a name that is not an export name", () => {
        expect(() => queuePath("kit-a-runPage", {})).toThrow();
    });
});

describe("enqueueNextPage", () => {
    it("enqueues the next page with its cursor and a stable id", async () => {
        const q = queue();
        const next = await enqueueNextPage(q, firstPage<string>("run/1"), "users/b", { delaySeconds: 5 });
        expect(next).toEqual({ runId: "run/1", page: 1, cursor: "users/b" });
        expect(q.sent).toEqual([{ data: next, options: { id: "run_1-p1", scheduleDelaySeconds: 5 } }]);
        expect(pageTaskId(next!)).toBe("run_1-p1");
    });
    it("stops without a cursor or at maxPages", async () => {
        const q = queue();
        expect(await enqueueNextPage(q, firstPage<string>("r"), null)).toBeNull();
        expect(await enqueueNextPage(q, { runId: "r", page: 1, cursor: "x" }, "y", { maxPages: 2 })).toBeNull();
        expect(q.sent).toEqual([]);
    });
    it("treats an already queued page as done, and rethrows anything else", async () => {
        await expect(enqueueNextPage(queue({ code: "functions/task-already-exists" }), firstPage<string>("r"), "c")).resolves.not.toBeNull();
        await expect(enqueueNextPage(queue({ code: "functions/internal-error" }), firstPage<string>("r"), "c")).rejects.toThrow();
    });
});
