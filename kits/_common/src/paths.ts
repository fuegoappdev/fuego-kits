/**
 * Path templates: `users/{uid}/orders/{orderId}`.
 *
 * A template is a slash-separated list of segments; a segment is either a
 * literal or a whole `{name}` wildcard (letters, digits and `_`, not starting
 * with a digit). Firestore paths have no empty segments, so neither do
 * templates nor the paths matched against them.
 */
const WILDCARD = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

export type Segment = { literal: string } | { name: string };

/** Splits and checks a template. Throws on an empty segment, a partial wildcard or a repeated name. */
export function parseTemplate(template: string): Segment[] {
    const raw = template.split("/");
    const seen = new Set<string>();
    return raw.map((part, i) => {
        if (part === "") {
            throw new Error(`empty segment ${i + 1} in path template ${JSON.stringify(template)}`);
        }
        const m = WILDCARD.exec(part);
        if (m) {
            const name = m[1] as string;
            if (seen.has(name)) {
                throw new Error(`wildcard {${name}} appears twice in ${JSON.stringify(template)}`);
            }
            seen.add(name);
            return { name };
        }
        if (part.includes("{") || part.includes("}")) {
            throw new Error(`segment ${JSON.stringify(part)} must be a whole {wildcard} or a literal`);
        }
        return { literal: part };
    });
}

/**
 * Matches a path against a template; returns the wildcard values, or null
 * when the path does not match (other length, other literal, empty segment).
 */
export function matchPath(template: string, path: string): Record<string, string> | null {
    const segments = parseTemplate(template);
    const parts = path.split("/");
    if (parts.length !== segments.length) {
        return null;
    }
    const params: Record<string, string> = {};
    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i] as Segment;
        const part = parts[i] as string;
        if (part === "") {
            return null;
        }
        if ("literal" in seg) {
            if (seg.literal !== part) {
                return null;
            }
        } else {
            params[seg.name] = part;
        }
    }
    return params;
}

/**
 * Fills a template from params (an event's `params`). Throws when a wildcard
 * has no value, an empty value, or a value holding a slash: a filled path
 * must never point somewhere else than the template says.
 */
export function fillTemplate(template: string, params: Record<string, string | undefined>): string {
    return parseTemplate(template)
        .map((seg) => {
            if ("literal" in seg) {
                return seg.literal;
            }
            const value = params[seg.name];
            if (value === undefined || value === "") {
                throw new Error(`no value for {${seg.name}}`);
            }
            if (value.includes("/")) {
                throw new Error(`the value of {${seg.name}} holds a slash`);
            }
            return value;
        })
        .join("/");
}

/** The wildcard names of a template, in order. */
export function templateParams(template: string): string[] {
    return parseTemplate(template).flatMap((seg) => ("name" in seg ? [seg.name] : []));
}
