// Opt-in (KIT_EMULATOR=1, run by the emulator job inside `firebase emulators:exec
// --only pubsub`): a notification published to the Pub/Sub emulator, as
// `gcloud pubsub topics publish` sends it, reaches the handler and is logged as
// a simulated stop. It drives the handler directly: the emulator job does not
// load kits into the Functions emulator.
import { describe, expect, it } from "vitest";
import { kitLogger } from "../../../_common/src/log.js";
import { handleNotification } from "../../src/lib.js";

const host = process.env.PUBSUB_EMULATOR_HOST;
const project = process.env.GCLOUD_PROJECT || "demo-fuego-kits";
const base = `http://${host}/v1/projects/${project}`;

async function call(method: string, path: string, body?: unknown): Promise<any> {
    const response = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok && response.status !== 409) throw new Error(`${method} ${path}: HTTP ${response.status}`);
    return response.status === 409 ? {} : response.json();
}

describe.skipIf(!host)("Pub/Sub emulator", () => {
    it("a published notification over the budget is logged as a simulated stop", async () => {
        const topic = `fuego-budget-alerts-${Date.now()}`;
        await call("PUT", `/topics/${topic}`);
        await call("PUT", `/subscriptions/${topic}-sub`, { topic: `projects/${project}/topics/${topic}` });
        const json = JSON.stringify({ budgetDisplayName: "Test", costAmount: 120, budgetAmount: 100, currencyCode: "EUR" });
        await call("POST", `/topics/${topic}:publish`, { messages: [{ data: Buffer.from(json).toString("base64") }] });

        let data: string | undefined;
        for (let i = 0; i < 20 && !data; i++) {
            const pulled = await call("POST", `/subscriptions/${topic}-sub:pull`, { maxMessages: 1 });
            data = pulled.receivedMessages?.[0]?.message?.data;
        }
        expect(data).toBeTypeOf("string");

        const lines: string[] = [];
        const at = (m: string) => lines.push(m);
        let unlinked = false;
        const outcome = await handleNotification(
            data,
            { mode: "simulate", threshold: 1, project: "demo-fuego-kits", notifyUrl: "" },
            {
                readBilling: async () => ({ enabled: true }),
                unlink: async () => {
                    unlinked = true;
                },
                notify: async () => undefined,
                log: kitLogger({ kit: "stop-billing", instance: "emulator", mode: "simulate" }, { debug: at, info: at, warn: at, error: at }),
            },
        );
        expect(outcome).toBe("would-unlink");
        expect(unlinked).toBe(false);
        expect(lines.join("\n")).toMatch(/\[simulate\] .*would unlink/);
    });
});
