import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["tests/**/*.test.ts"],
        // tests/emulator/ runs only in the emulator job (see kits/README.md).
        exclude: ["tests/emulator/**"],
        // The discovery test packs and installs the kit.
        testTimeout: 300_000,
    },
});
