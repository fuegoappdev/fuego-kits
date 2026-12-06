// The kit's deploy surface: params and the exported function, nothing else.
import { onSchedule } from "firebase-functions/scheduler";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { configFromParams } from "./config.js";
import { greet } from "./lib.js";

export const KIT_ID = "hello-kit";

export const greetDaily = onSchedule({ schedule: "every 24 hours" }, async () => {
    greet(configFromParams(), kitLogger({ kit: KIT_ID, instance: instanceId() }));
});
