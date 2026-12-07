// The kit's deploy surface: params, roles, APIs and the exported function,
// nothing else. No Admin SDK call, no param.value() and no network here: the
// billing client is created on the first notification.
import type { CloudBillingClient } from "@google-cloud/billing";
import { onMessagePublished } from "firebase-functions/pubsub";
import { requiresAPI, requiresRole, type Role } from "firebase-functions/v2";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { parseMode } from "../../_common/src/mode.js";
import { BUDGET_TOPIC, configFromParams, MODE, NOTIFY_URL } from "./config.js";
import { type Billing, handleNotification, type NotifyBody } from "./lib.js";

export const KIT_ID = "stop-billing";

// projects.updateBillingInfo with an empty account: unlinks the billing account
// (resourcemanager.projects.deleteBillingAssignment). No role on the billing account.
requiresRole("roles/billing.projectManager");
// projects.getBillingInfo needs resourcemanager.projects.get, which Project
// Billing Manager lacks; the kit's own service account has no other role.
// The cast: the Role type wants a dot that basic roles lack; requiresRole's
// own check accepts it.
requiresRole("roles/browser" as Role);
// The Pub/Sub trigger: Eventarc delivers the message to the Cloud Run service.
requiresRole("roles/eventarc.eventReceiver");
requiresRole("roles/run.invoker");
requiresAPI("cloudbilling.googleapis.com", "Reads whether billing is on for the project and unlinks the billing account.");

let billingClient: CloudBillingClient | undefined;

async function billing(): Promise<CloudBillingClient> {
    if (!billingClient) {
        const { CloudBillingClient } = await import("@google-cloud/billing");
        billingClient = new CloudBillingClient();
    }
    return billingClient;
}

async function readBilling(project: string): Promise<Billing> {
    try {
        const [info] = await (await billing()).getProjectBillingInfo({ name: `projects/${project}` });
        return { enabled: Boolean(info.billingEnabled) };
    } catch (error) {
        return { error };
    }
}

async function unlink(project: string): Promise<unknown> {
    const [info] = await (await billing()).updateProjectBillingInfo({
        name: `projects/${project}`,
        projectBillingInfo: { billingAccountName: "" },
    });
    return info;
}

async function notify(url: string, body: NotifyBody): Promise<void> {
    if (!url.startsWith("https://")) throw new Error("the address is not HTTPS");
    let response: Response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
        });
    } catch (error) {
        // Never the URL: fetch's errors may name it.
        throw new Error(error instanceof Error && error.name === "TimeoutError" ? "timed out" : "the request failed");
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

/**
 * One budget notification. Not retried: a retried unlink has no value, and the
 * next notification (several a day) repeats the decision.
 */
export const onBudgetAlert = onMessagePublished({ topic: BUDGET_TOPIC, retry: false, secrets: [NOTIFY_URL] }, async (event) => {
    const log = kitLogger({ kit: KIT_ID, instance: instanceId(), mode: parseMode(MODE.value()) });
    let config;
    try {
        config = configFromParams();
    } catch (error) {
        log.error(`${error instanceof Error ? error.message : String(error)} Nothing was unlinked.`);
        return;
    }
    await handleNotification(event.data.message.data, config, {
        readBilling,
        unlink,
        notify,
        log: log.with({ messageId: event.data.message.messageId }),
    });
});
