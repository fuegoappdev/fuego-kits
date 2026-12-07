import { describe, expect, it } from "vitest";
import { configFromValues } from "../src/config.js";

const base = { queueCollection: "scheduled_writes", allowedPrefixes: ["posts"], batchSize: 100, afterDelivery: "keep", deliveredAtField: "", leaseSeconds: 120 };

describe("configFromValues", () => {
    it("keeps valid values", () => {
        expect(configFromValues(base)).toEqual({ ...base, afterDelivery: "keep" });
    });
    it("cleans the prefixes and the queue path", () => {
        const c = configFromValues({ ...base, queueCollection: " /tenants/t1/queue/ ", allowedPrefixes: [" /posts/ ", ""] });
        expect(c.queueCollection).toBe("tenants/t1/queue");
        expect(c.allowedPrefixes).toEqual(["posts"]);
    });
    it("bounds the numbers and reads AFTER_DELIVERY", () => {
        const c = configFromValues({ ...base, batchSize: 0, leaseSeconds: 5, afterDelivery: " Delete ", deliveredAtField: " publishedAt " });
        expect(c).toMatchObject({ batchSize: 100, leaseSeconds: 60, afterDelivery: "delete", deliveredAtField: "publishedAt" });
        expect(configFromValues({ ...base, batchSize: 5000 }).batchSize).toBe(500);
        expect(configFromValues({ ...base, afterDelivery: "other" }).afterDelivery).toBe("keep");
    });
});
