// The X-Fuego-Signature header: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">.
import { createHmac } from "node:crypto";

/** The value of SIGNING_SECRET that turns signing off (a secret cannot be left unset at deploy). */
export const NO_SIGNING = "none";

export function signingEnabled(secret: string): boolean {
    const v = secret.trim();
    return v !== "" && v.toLowerCase() !== NO_SIGNING;
}

export function signatureHeader(secret: string, body: string, unixSeconds: number): string {
    const t = Math.floor(unixSeconds);
    const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    return `t=${t},v1=${v1}`;
}
