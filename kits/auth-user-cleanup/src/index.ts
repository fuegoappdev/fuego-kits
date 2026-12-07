// The kit's deploy surface: params, roles, APIs and the exported functions,
// nothing else. No Admin SDK call, no param.value() and no network here: the
// Admin SDK starts on the first run.
import type { Auth } from "firebase-admin/auth";
import { onSchedule } from "firebase-functions/scheduler";
import { onTaskDispatched } from "firebase-functions/tasks";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { instanceId, type KitLogger, kitLogger } from "../../_common/src/log.js";
import { queuePath } from "../../_common/src/tasks.js";
import { configFromParams, SCHEDULE, tenantId } from "./config.js";
import { type AuthLike, cleanupPage as runPage, type Deps, type PagePayload, startRun } from "./lib.js";

export const KIT_ID = "auth-user-cleanup";

// auth.listUsers, auth.deleteUser and auth.deleteUsers (Identity Toolkit
// accounts:batchGet, accounts:delete, accounts:batchDelete).
requiresRole("roles/firebaseauth.admin");
// startCleanup and cleanupPage enqueue the next page (getFunctions().taskQueue().enqueue).
requiresRole("roles/cloudtasks.enqueuer");
// Cloud Scheduler calls startCleanup, and Cloud Tasks calls cleanupPage, as the
// kit's service account (the identity the deploy and enqueue give them).
requiresRole("roles/run.invoker");
requiresAPI("identitytoolkit.googleapis.com", "Lists and deletes the project's Firebase Authentication users.");

async function deps(log: KitLogger): Promise<Deps> {
    const { getApps, initializeApp } = await import("firebase-admin/app");
    const { getAuth } = await import("firebase-admin/auth");
    const { getFunctions } = await import("firebase-admin/functions");
    // The default app by name: another function of the same codebase may have
    // started a named app in this process, and getAuth() reads the default one.
    if (!getApps().some((app) => app.name === "[DEFAULT]")) initializeApp();
    const tenant = tenantId();
    const auth: Auth | ReturnType<ReturnType<Auth["tenantManager"]>["authForTenant"]> = tenant
        ? getAuth().tenantManager().authForTenant(tenant)
        : getAuth();
    return {
        auth: auth as unknown as AuthLike,
        queue: getFunctions().taskQueue<PagePayload>(queuePath("cleanupPage")),
        log: tenant ? log.with({ tenant }) : log,
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };
}

/** Starts a run on the schedule: enqueues its first page. */
export const startCleanup = onSchedule({ schedule: SCHEDULE.toCEL() }, async (event) => {
    const config = configFromParams();
    const log = kitLogger({ kit: KIT_ID, instance: instanceId(), mode: config.mode });
    await startRun(event.scheduleTime, config, await deps(log));
});

/** One page of a run: list 1,000 users, delete the matching ones, enqueue the next page. */
export const cleanupPage = onTaskDispatched<PagePayload>(
    {
        retryConfig: { maxAttempts: 3, minBackoffSeconds: 60 },
        rateLimits: { maxConcurrentDispatches: 1 },
        timeoutSeconds: 540,
    },
    async (request) => {
        const config = configFromParams();
        const log = kitLogger({ kit: KIT_ID, instance: instanceId(), mode: config.mode });
        await runPage(request.data, config, await deps(log));
    },
);
