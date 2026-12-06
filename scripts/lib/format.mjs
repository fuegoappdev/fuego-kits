// JSON in the layout of catalog/sources.json: two-space indent, arrays of
// plain values on one line, so a version bump is a one-line diff.

export function formatSources(value, indent = '') {
    const inner = `${indent}  `;
    if (Array.isArray(value)) {
        if (value.every((x) => x === null || typeof x !== 'object')) {
            return `[${value.map((x) => JSON.stringify(x)).join(', ')}]`;
        }
        return `[\n${value.map((x) => inner + formatSources(x, inner)).join(',\n')}\n${indent}]`;
    }
    if (value && typeof value === 'object') {
        const entries = Object.entries(value).filter(([, x]) => x !== undefined);
        if (!entries.length) return '{}';
        return `{\n${entries.map(([k, x]) => `${inner}${JSON.stringify(k)}: ${formatSources(x, inner)}`).join(',\n')}\n${indent}}`;
    }
    return JSON.stringify(value);
}
