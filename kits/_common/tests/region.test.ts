import { describe, expect, it } from "vitest";
import { firestoreLocationToFunctionRegion, regionOption } from "../src/region.js";

describe("region", () => {
    it("maps multi-regions to a region inside them", () => {
        expect(firestoreLocationToFunctionRegion("nam5")).toBe("us-central1");
        expect(firestoreLocationToFunctionRegion(" NAM7 ")).toBe("us-central1");
        expect(firestoreLocationToFunctionRegion("eur3")).toBe("europe-west1");
    });
    it("passes regions through in lower case, and nothing for blank", () => {
        expect(firestoreLocationToFunctionRegion("Europe-West8")).toBe("europe-west8");
        expect(firestoreLocationToFunctionRegion("  ")).toBeUndefined();
        expect(firestoreLocationToFunctionRegion(undefined)).toBeUndefined();
    });
    it("gives the region option from DATABASE_REGION", () => {
        expect(regionOption({ DATABASE_REGION: "eur3" })).toEqual({ region: "europe-west1" });
        expect(regionOption({})).toEqual({});
    });
});
