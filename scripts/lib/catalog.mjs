// Catalog format v1: the shared rules of the generator. The Fuego app applies
// the same rules (internal/functions/catalog/validate.go) before trusting a
// downloaded catalog, so a change here must land there too.

import { parse } from './semver.mjs';

export const SCHEMA_VERSION = 1;
/**
 * Revision of what the generator writes for one kit version. A version
 * described by the same revision is reused from the committed catalog (npm
 * versions are immutable); bump it whenever the discovery or the fields it
 * produces change, so the next build describes every version again.
 */
export const GENERATOR_REVISION = 3;
/** Most entries a kit's `versions` may hold. */
export const MAX_VERSIONS = 10;
export const VERSION_STATUSES = ['available', 'preview'];
export const STATUSES = ['available', 'preview', 'announced'];
export const PARAM_TYPES = ['string', 'int', 'float', 'boolean', 'list', 'secret'];
/** Most notes a kit's `migrationNotes` may hold, and most characters in one. */
export const MAX_MIGRATION_NOTES = 5;
export const MAX_MIGRATION_NOTE_CHARS = 300;

const KIT_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const NPM_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
/** An exact semantic version without build metadata, valid semver. */
const EXACT_VERSION = { test: (v) => EXACT_VERSION_PATTERN.test(v) && parse(v) !== null };
const PARAM_NAME = /^[A-Z][A-Z0-9_]*$/;
const EXTENSION_REF = /^[a-z0-9-]+\/[a-z0-9-]+$/;
const README_PATH = /^readme\/[a-z0-9_-]+\.md$/;

/** Trigger kind of a manifest endpoint (same kinds as the Fuego app). */
export function triggerKind(endpoint) {
    if (endpoint.httpsTrigger) return 'https';
    if (endpoint.callableTrigger) return 'callable';
    if (endpoint.taskQueueTrigger) return 'taskQueue';
    if (endpoint.scheduleTrigger) return 'scheduled';
    if (endpoint.blockingTrigger) return 'blocking';
    const type = endpoint.eventTrigger?.eventType ?? '';
    const kinds = [
        ['google.cloud.firestore.', 'firestore'],
        ['google.cloud.datastore.', 'datastore'],
        ['google.cloud.storage.', 'storage'],
        ['google.cloud.pubsub.', 'pubsub'],
        ['google.firebase.database.', 'database'],
        ['google.firebase.auth.', 'auth'],
        ['google.firebase.remoteconfig.', 'remoteConfig'],
        ['google.firebase.testlab.', 'testLab'],
        ['google.firebase.firebasealerts.', 'alerts']
    ];
    for (const [prefix, kind] of kinds) {
        if (type.startsWith(prefix)) return kind;
    }
    return type ? 'eventarc' : 'other';
}

/** One catalog function per manifest endpoint, sorted by name. */
export function describeFunctions(endpoints = {}) {
    return Object.entries(endpoints)
        .map(([name, ep]) => {
            const fn = { name, trigger: triggerKind(ep) };
            const et = ep.eventTrigger;
            if (et) {
                fn.eventType = et.eventType;
                const resource =
                    et.eventFilterPathPatterns?.document ??
                    et.eventFilters?.document ??
                    et.eventFilterPathPatterns?.ref ??
                    et.eventFilters?.bucket ??
                    et.eventFilters?.topic;
                if (typeof resource === 'string') fn.resource = resource;
            }
            if (ep.blockingTrigger?.eventType) fn.eventType = ep.blockingTrigger.eventType;
            if (typeof ep.scheduleTrigger?.schedule === 'string') fn.schedule = ep.scheduleTrigger.schedule;
            return fn;
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** Errors of a catalog document; empty when it is valid. */
export function validateCatalog(catalog) {
    const errors = [];
    const err = (msg) => errors.push(msg);
    if (catalog?.schemaVersion !== SCHEMA_VERSION) err(`schemaVersion must be ${SCHEMA_VERSION}`);
    if (typeof catalog?.updatedAt !== 'string' || !catalog.updatedAt) err('updatedAt is required');
    const publishers = catalog?.publishers ?? {};
    if (!Array.isArray(catalog?.kits)) {
        err('kits must be an array');
        return errors;
    }
    const ids = new Set();
    for (const kit of catalog.kits) {
        const where = `kit ${kit?.id ?? '?'}`;
        if (!KIT_ID.test(kit?.id ?? '')) err(`${where}: invalid id`);
        if (ids.has(kit.id)) err(`${where}: duplicate id`);
        ids.add(kit.id);
        if (!kit.name) err(`${where}: name is required`);
        if (!publishers[kit.publisher]) err(`${where}: unknown publisher ${kit.publisher}`);
        if (!NPM_NAME.test(kit.package ?? '')) err(`${where}: invalid package`);
        if (!EXACT_VERSION.test(kit.version ?? '')) err(`${where}: version must be exact`);
        if (!STATUSES.includes(kit.status)) err(`${where}: invalid status`);
        if (kit.status !== 'announced' && !/^sha512-/.test(kit.integrity ?? '')) err(`${where}: sha512 integrity is required`);
        if (kit.readme !== undefined && !README_PATH.test(kit.readme)) err(`${where}: readme must be readme/<file>.md`);
        for (const key of ['repository', 'homepage', 'npmUrl']) {
            if (kit[key] !== undefined && !String(kit[key]).startsWith('https://')) err(`${where}: ${key} must be https`);
        }
        for (const ref of kit.replaces ?? []) {
            if (!EXTENSION_REF.test(ref)) err(`${where}: invalid extension reference ${ref}`);
        }
        if (kit.migrationNotes !== undefined) validateMigrationNotes(kit, where, err);
        validateParams(kit.params, where, err);
        if (kit.versions !== undefined) validateVersions(kit, where, err);
    }
    return errors;
}

// migrationNotes: what someone migrating from an extension in `replaces` must
// know, shown by Fuego's migration dialog as plain text. A note is one line of
// text: trimmed, not empty, at most MAX_MIGRATION_NOTE_CHARS characters
// (counted as code points), with no control character (C0, DEL, C1) nor line
// or paragraph separator (U+2028, U+2029), and no markup (`<` or `>`), so no
// client ever has to escape or render it.
/** The migrationNotes of a sources.json entry as the catalog carries them: left out when there are none. */
export function migrationNotesOf(source) {
    return Array.isArray(source.migrationNotes) && source.migrationNotes.length === 0 ? undefined : source.migrationNotes;
}

function validateMigrationNotes(kit, where, err) {
    const notes = kit.migrationNotes;
    if (!Array.isArray(notes)) {
        err(`${where}: migrationNotes must be an array`);
        return;
    }
    if (!kit.replaces?.length) err(`${where}: migrationNotes needs replaces`);
    if (notes.length > MAX_MIGRATION_NOTES) err(`${where}: at most ${MAX_MIGRATION_NOTES} migration notes`);
    notes.forEach((note, i) => {
        const at = `${where}: migration note ${i + 1}`;
        if (typeof note !== 'string') return err(`${at} must be a string`);
        if (!note.trim()) return err(`${at} is empty`);
        if (note !== note.trim()) err(`${at} has leading or trailing spaces`);
        if ([...note].length > MAX_MIGRATION_NOTE_CHARS) err(`${at} is longer than ${MAX_MIGRATION_NOTE_CHARS} characters`);
        if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(note)) err(`${at} has a control character or a line break`);
        if (/[<>]/.test(note)) err(`${at} must be plain text (no < or >)`);
    });
}

function validateParams(params, where, err) {
    const names = new Set();
    for (const p of params ?? []) {
        if (!PARAM_NAME.test(p?.name ?? '')) err(`${where}: invalid param name ${p?.name}`);
        if (names.has(p.name)) err(`${where}: duplicate param ${p.name}`);
        names.add(p.name);
        if (!PARAM_TYPES.includes(p.type)) err(`${where}: param ${p.name} has invalid type ${p.type}`);
    }
}

// versions lists every installable version, the top-level one included with
// the same integrity. Older Fuego builds ignore the member and install the
// top-level version.
function validateVersions(kit, where, err) {
    if (!Array.isArray(kit.versions) || kit.versions.length === 0) {
        err(`${where}: versions must be a non-empty array`);
        return;
    }
    if (kit.status === 'announced') err(`${where}: an announced kit lists no versions`);
    if (kit.versions.length > MAX_VERSIONS) err(`${where}: at most ${MAX_VERSIONS} versions`);
    const seen = new Set();
    for (const v of kit.versions) {
        const at = `${where}@${v?.version ?? '?'}`;
        if (!EXACT_VERSION.test(v?.version ?? '')) err(`${at}: version must be exact`);
        if (seen.has(v.version)) err(`${at}: duplicate version`);
        seen.add(v.version);
        if (!VERSION_STATUSES.includes(v.status)) err(`${at}: invalid status`);
        if (!/^sha512-/.test(v.integrity ?? '')) err(`${at}: sha512 integrity is required`);
        if (v.npmUrl !== undefined && !String(v.npmUrl).startsWith('https://')) err(`${at}: npmUrl must be https`);
        validateParams(v.params, at, err);
    }
    const top = kit.versions.find((v) => v.version === kit.version);
    if (!top) err(`${where}: versions must include ${kit.version}`);
    else if (top.integrity !== kit.integrity) err(`${where}: versions disagree on the integrity of ${kit.version}`);
}
