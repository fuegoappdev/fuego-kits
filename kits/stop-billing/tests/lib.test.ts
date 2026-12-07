// The decision table of stop-billing, ported from Fuego's devtools-demo
// stop-billing function (budget.test.js) and extended for the kit.
import { describe, expect, it, vi } from "vitest";
import { kitLogger } from "../../_common/src/log.js";
import type { Mode } from "../../_common/src/mode.js";
import {
    type Billing,
    type Deps,
    type KitConfig,
    handleNotification,
    nextStep,
    parseNotification,
    parseThreshold,
    THRESHOLD_PATTERN,
} from "../src/lib.js";

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");

/** A notification as Cloud Billing sends it (the fields of today's format). */
function notification(costAmount: number, budgetAmount = 100) {
    return encode({
        budgetDisplayName: "Acme budget",
        alertThresholdExceeded: 1.0,
        costAmount,
        costIntervalStart: "2026-12-01T08:00:00Z",
        budgetAmount,
        budgetAmountType: "SPECIFIED_AMOUNT",
        currencyCode: "EUR",
    });
}

type Line = [level: string, message: string, fields: Record<string, unknown>];

function setup(mode: Mode, billing: Billing = { enabled: true }, extra: Partial<KitConfig> = {}) {
    const lines: Line[] = [];
    const at = (level: string) => (m: string, f: Record<string, unknown>) => lines.push([level, m, f]);
    const log = kitLogger(
        { kit: "stop-billing", instance: "test", mode },
        { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") },
    );
    const deps: Deps = {
        readBilling: vi.fn(async () => billing),
        unlink: vi.fn(async () => undefined),
        notify: vi.fn(async () => undefined),
        log,
    };
    const config: KitConfig = { mode, threshold: 1, project: "acme", notifyUrl: "", ...extra };
    return { lines, deps, config };
}

const levels = (lines: Line[]) => lines.map(([level]) => level);

describe("parseNotification", () => {
    it("reads the base64 JSON of the Pub/Sub message", () => {
        const n = parseNotification(notification(4.2, 5));
        expect(n).toMatchObject({ costAmount: 4.2, budgetAmount: 5, currencyCode: "EUR", budgetDisplayName: "Acme budget" });
    });

    it.each([
        ["no data", undefined, /no data/],
        ["empty data", "", /no data/],
        ["not base64 JSON", Buffer.from("not json").toString("base64"), /not JSON/],
        ["base64 that is not base64", "%%%***", /not JSON/],
        ["a JSON array", encode([1, 2]), /not a budget notification/],
        ["a cost as a string", encode({ costAmount: "4", budgetAmount: 5 }), /costAmount/],
        ["no budget amount", encode({ costAmount: 4 }), /budgetAmount/],
        ["a negative cost", encode({ costAmount: -1, budgetAmount: 5 }), /costAmount/],
        ["a zero budget", encode({ costAmount: 1, budgetAmount: 0 }), /budgetAmount/],
        ["a negative budget", encode({ costAmount: 1, budgetAmount: -5 }), /budgetAmount/],
    ])("refuses %s", (_name, data, message) => {
        expect(() => parseNotification(data)).toThrow(message);
    });
});

describe("parseThreshold", () => {
    it.each([
        ["1", 1],
        ["1.0", 1],
        ["0.5", 0.5],
        [" 1.2 ", 1.2],
    ])("reads %j", (raw, value) => expect(parseThreshold(raw)).toBe(value));

    it.each(["0", "0.0", "-1", "", "abc", "1,5", "Infinity", "NaN"])("refuses %j", (raw) => {
        expect(() => parseThreshold(raw)).toThrow(/THRESHOLD/);
    });

    it("the wizard's pattern accepts exactly what the kit accepts", () => {
        const pattern = new RegExp(THRESHOLD_PATTERN);
        for (const raw of ["1", "1.0", "0.5", " 1.2 ", "2", "10.25", "0.01"]) expect(pattern.test(raw), raw).toBe(true);
        for (const raw of ["0", "0.0", "-1", "", "abc", "1,5", "Infinity", "NaN", ".5", "1."]) {
            expect(pattern.test(raw), raw).toBe(false);
            expect(() => parseThreshold(raw)).toThrow();
        }
    });
});

describe("nextStep", () => {
    const over = { costAmount: 120, budgetAmount: 100 };
    it("does nothing under the threshold, whatever the billing", () => {
        expect(nextStep({ costAmount: 99.99, budgetAmount: 100 }, 1, { enabled: true }, "enforce").action).toBe("none");
    });
    it("acts at the threshold, included", () => {
        expect(nextStep({ costAmount: 100, budgetAmount: 100 }, 1, { enabled: true }, "enforce").action).toBe("unlink");
        expect(nextStep({ costAmount: 100, budgetAmount: 100 }, 1, { enabled: true }, "simulate").action).toBe("would-unlink");
    });
    it("does nothing when billing is already off", () => {
        expect(nextStep(over, 1, { enabled: false }, "enforce")).toMatchObject({ action: "none", level: "info" });
    });
    it("never unlinks when billing cannot be read, in both modes", () => {
        for (const mode of ["simulate", "enforce"] as const) {
            expect(nextStep(over, 1, { error: new Error("denied") }, mode)).toMatchObject({ action: "none", level: "error" });
        }
    });
});

describe("handleNotification", () => {
    it("logs both amounts at info under the threshold and reads nothing", async () => {
        const { lines, deps, config } = setup("enforce");
        expect(await handleNotification(notification(40), config, deps)).toBe("none");
        expect(lines).toHaveLength(1);
        const [level, message, fields] = lines[0]!;
        expect(level).toBe("info");
        expect(message).toMatch(/^\[enforce\] /);
        expect(fields).toMatchObject({ costAmount: 40, budgetAmount: 100, currency: "EUR", threshold: 1, mode: "enforce" });
        expect(deps.readBilling).not.toHaveBeenCalled();
        expect(deps.unlink).not.toHaveBeenCalled();
        expect(deps.notify).not.toHaveBeenCalled();
    });

    it("simulate over the threshold: logs would unlink and writes nothing", async () => {
        const { lines, deps, config } = setup("simulate");
        expect(await handleNotification(notification(120), config, deps)).toBe("would-unlink");
        expect(deps.readBilling).toHaveBeenCalledWith("acme");
        expect(deps.unlink).not.toHaveBeenCalled();
        expect(lines.map(([, m]) => m).join("\n")).toMatch(/\[simulate\] .*would unlink/i);
    });

    it("enforce over the threshold: unlinks once", async () => {
        const { lines, deps, config } = setup("enforce");
        expect(await handleNotification(notification(120), config, deps)).toBe("unlinked");
        expect(deps.unlink).toHaveBeenCalledTimes(1);
        expect(deps.unlink).toHaveBeenCalledWith("acme");
        expect(levels(lines)).not.toContain("error");
    });

    it("is idempotent: billing already off does nothing", async () => {
        const { deps, config } = setup("enforce", { enabled: false });
        expect(await handleNotification(notification(120), config, deps)).toBe("none");
        expect(deps.unlink).not.toHaveBeenCalled();
        expect(deps.notify).not.toHaveBeenCalled();
    });

    it.each(["simulate", "enforce"] as const)("%s: unreadable billing is an error, never an unlink", async (mode) => {
        const { lines, deps, config } = setup(mode, { error: new Error("PERMISSION_DENIED") });
        expect(await handleNotification(notification(120), config, deps)).toBe("failed");
        expect(deps.unlink).not.toHaveBeenCalled();
        expect(levels(lines)).toContain("error");
        expect(lines.find(([l]) => l === "error")?.[1]).toMatch(/PERMISSION_DENIED/);
    });

    it.each([
        ["not base64 JSON", "%%%"],
        ["missing amounts", encode({ budgetDisplayName: "x" })],
        ["a zero budget", encode({ costAmount: 5, budgetAmount: 0 })],
        ["a negative budget", encode({ costAmount: 5, budgetAmount: -1 })],
        ["no data", undefined],
    ])("a malformed message (%s) is an error log, no unlink", async (_name, data) => {
        const { lines, deps, config } = setup("enforce");
        expect(await handleNotification(data, config, deps)).toBe("failed");
        expect(levels(lines)).toEqual(["error"]);
        expect(deps.readBilling).not.toHaveBeenCalled();
        expect(deps.unlink).not.toHaveBeenCalled();
    });

    it("no project id: error, no unlink", async () => {
        const { lines, deps, config } = setup("enforce", { enabled: true }, { project: "" });
        expect(await handleNotification(notification(120), config, deps)).toBe("failed");
        expect(levels(lines)).toEqual(["error"]);
        expect(deps.unlink).not.toHaveBeenCalled();
    });

    it("an unlink that fails is an error log and a failed outcome", async () => {
        const { lines, deps, config } = setup("enforce");
        deps.unlink = vi.fn(async () => {
            throw new Error("boom");
        });
        expect(await handleNotification(notification(120), config, deps)).toBe("failed");
        expect(lines.at(-1)?.[0]).toBe("error");
    });

    describe("THRESHOLD", () => {
        it("0.5 acts at half the budget", async () => {
            const { deps, config } = setup("enforce", { enabled: true }, { threshold: 0.5 });
            expect(await handleNotification(notification(49.99), config, deps)).toBe("none");
            expect(await handleNotification(notification(50), config, deps)).toBe("unlinked");
        });
        it("1.2 waits for 120% of the budget", async () => {
            const { deps, config } = setup("enforce", { enabled: true }, { threshold: 1.2 });
            expect(await handleNotification(notification(119), config, deps)).toBe("none");
            expect(deps.unlink).not.toHaveBeenCalled();
            expect(await handleNotification(notification(120), config, deps)).toBe("unlinked");
        });
    });

    describe("NOTIFY_URL", () => {
        const url = "https://hooks.example.com/budget";

        it("posts one message after a simulated stop", async () => {
            const { deps, config } = setup("simulate", { enabled: true }, { notifyUrl: url });
            await handleNotification(notification(120), config, deps);
            expect(deps.notify).toHaveBeenCalledTimes(1);
            expect(deps.notify).toHaveBeenCalledWith(url, {
                project: "acme",
                mode: "simulate",
                costAmount: 120,
                budgetAmount: 100,
                currency: "EUR",
                action: "would-unlink",
            });
        });

        it("posts after the unlink, with the action taken", async () => {
            const { deps, config } = setup("enforce", { enabled: true }, { notifyUrl: url });
            await handleNotification(notification(120), config, deps);
            expect(vi.mocked(deps.unlink).mock.invocationCallOrder[0]!).toBeLessThan(
                vi.mocked(deps.notify).mock.invocationCallOrder[0]!,
            );
            expect(vi.mocked(deps.notify).mock.calls[0]![1]).toMatchObject({ action: "unlinked", mode: "enforce" });
        });

        it("reports a failed unlink too", async () => {
            const { deps, config } = setup("enforce", { enabled: true }, { notifyUrl: url });
            deps.unlink = vi.fn(async () => {
                throw new Error("boom");
            });
            await handleNotification(notification(120), config, deps);
            expect(vi.mocked(deps.notify).mock.calls[0]![1]).toMatchObject({ action: "unlink-failed" });
        });

        it("a failing POST never changes the decision", async () => {
            const { lines, deps, config } = setup("enforce", { enabled: true }, { notifyUrl: url });
            deps.notify = vi.fn(async () => {
                throw new Error("503");
            });
            expect(await handleNotification(notification(120), config, deps)).toBe("unlinked");
            expect(deps.unlink).toHaveBeenCalledTimes(1);
            expect(levels(lines)).toContain("warn");
            // The URL is a secret: never in the logs.
            expect(JSON.stringify(lines)).not.toContain("hooks.example.com");
        });

        it("posts nothing under the threshold or with billing already off", async () => {
            const under = setup("enforce", { enabled: true }, { notifyUrl: url });
            await handleNotification(notification(10), under.config, under.deps);
            const off = setup("enforce", { enabled: false }, { notifyUrl: url });
            await handleNotification(notification(120), off.config, off.deps);
            expect(under.deps.notify).not.toHaveBeenCalled();
            expect(off.deps.notify).not.toHaveBeenCalled();
        });

        it("posts nothing without a URL", async () => {
            const { deps, config } = setup("enforce");
            await handleNotification(notification(120), config, deps);
            expect(deps.notify).not.toHaveBeenCalled();
        });
    });
});
