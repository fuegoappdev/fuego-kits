import { defineConfig } from "vitest/config";

// KIT_EMULATOR=1 runs tests/emulator/ only (the emulator job, see kits/README.md);
// otherwise those are left out.
const emulator = Boolean(process.env.KIT_EMULATOR);

export default defineConfig({
    test: {
        include: emulator ? ["tests/emulator/**/*.test.ts"] : ["tests/**/*.test.ts"],
        exclude: emulator ? [] : ["tests/emulator/**"],
        // The discovery test packs and installs the kit.
        testTimeout: 300_000,
    },
});
