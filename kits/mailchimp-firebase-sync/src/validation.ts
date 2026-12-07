/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: TypeScript, ES module imports. The schemas are
 * unchanged.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// The upstream file (functions/validation.js) carried no header; the header
// is the one of the repository's other sources (Apache-2.0, see NOTICE).
import { Validator } from "jsonschema";

const v = new Validator();

const multidimensionalSelectorSchema = {
    id: "/MultiDimensionalSelector",
    type: "object",
    properties: {
        documentPath: { type: "string" },
    },
    required: ["documentPath"],
};

const tagConfigSchema = {
    id: "/TagConfig",
    type: "object",
    properties: {
        memberTags: {
            type: "array",
            items: {
                oneOf: [{ type: "string" }, { $ref: multidimensionalSelectorSchema.id }],
            },
        },
        subscriberEmail: { type: "string" },
    },
    required: ["memberTags", "subscriberEmail"],
};

const eventsConfigSchema = {
    id: "/EventsConfig",
    type: "object",
    properties: {
        memberEvents: {
            type: "array",
            items: {
                oneOf: [{ type: "string" }, { $ref: multidimensionalSelectorSchema.id }],
            },
        },
        subscriberEmail: { type: "string" },
    },
    required: ["memberEvents", "subscriberEmail"],
};

const mergeFieldsExtendedConfigSchema = {
    id: "/MergeFieldExtendedConfig",
    type: "object",
    properties: {
        mailchimpFieldName: { type: "string" },
        typeConversion: { type: "string", enum: ["none", "timestampToDate", "stringToNumber"] },
        when: { type: "string", enum: ["changed", "always"] },
    },
    required: ["mailchimpFieldName"],
};

const mergeFieldsConfigSchema = {
    id: "/MergeFieldsConfig",
    type: "object",
    properties: {
        mergeFields: {
            type: "object",
            additionalProperties: {
                oneOf: [{ type: "string" }, { $ref: mergeFieldsExtendedConfigSchema.id }],
            },
        },
        statusField: {
            type: "object",
            properties: {
                documentPath: { type: "string" },
                statusFormat: { type: "string", enum: ["boolean", "string"] },
            },
            required: ["documentPath"],
        },
        subscriberEmail: { type: "string" },
    },
    required: ["mergeFields", "subscriberEmail"],
};

v.addSchema(mergeFieldsExtendedConfigSchema, mergeFieldsExtendedConfigSchema.id);
v.addSchema(multidimensionalSelectorSchema, multidimensionalSelectorSchema.id);

export const validateTagConfig = (tagConfig: unknown) => v.validate(tagConfig, tagConfigSchema);
export const validateEventsConfig = (eventsConfig: unknown) => v.validate(eventsConfig, eventsConfigSchema);
export const validateMergeFieldsConfig = (mergeFieldsConfig: unknown) => v.validate(mergeFieldsConfig, mergeFieldsConfigSchema);
