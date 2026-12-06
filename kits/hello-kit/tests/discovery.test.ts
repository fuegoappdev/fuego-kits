// The deploy manifest of the packed kit, as the catalog and `firebase deploy`
// read it, against the committed snapshot. A changed param, function, role or
// API fails here until the snapshot is updated on purpose (`vitest run -u`):
// a param renamed by accident would break every installed instance.
import { expect, it } from "vitest";
import { discoverPackedKit } from "../../../scripts/lib/kit-manifest.mjs";

it("deploy manifest matches the snapshot", async () => {
    const kit = await discoverPackedKit(new URL("..", import.meta.url));
    expect(kit.files).toContain("lib/index.js");
    expect(Object.keys(kit.summary.endpoints).length).toBeGreaterThan(0);
    await expect(`${JSON.stringify(kit.summary, null, 2)}\n`).toMatchFileSnapshot("./manifest.snapshot.json");
});
