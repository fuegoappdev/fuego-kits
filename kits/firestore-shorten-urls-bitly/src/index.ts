// The kit's deploy surface: params, roles, APIs and the exported functions,
// nothing else. No Admin SDK call, no param.value() and no network here.
import { onSchedule } from "firebase-functions/scheduler";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { configFromParams } from "./config.js";
import { runOnce } from "./lib.js";

export const KIT_ID = "firestore-shorten-urls-bitly";

export const run = onSchedule({ schedule: "every 24 hours" }, async () => {
    const config = configFromParams();
    await runOnce(config, kitLogger({ kit: KIT_ID, instance: instanceId(), mode: config.mode }));
});
