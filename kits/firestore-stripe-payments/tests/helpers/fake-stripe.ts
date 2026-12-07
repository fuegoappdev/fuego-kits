// A real Stripe client (the kit's stripe 11.15.0) that cannot reach the
// network: its HTTP client refuses every request. The create, retrieve,
// update and delete calls the kit makes are replaced by recorders, each
// answered by the test (an unanswered call fails), so a test pins the exact
// Stripe calls a handler makes. The webhooks API stays the real one, so
// signatures are checked (and made) by the Stripe library itself.
import type Stripe from "stripe";

type StripeCtor = typeof Stripe;

export interface StripeCall {
    method: string;
    args: unknown[];
}

/** The Stripe methods the kit calls. */
export const STRIPE_METHODS = [
    "customers.create",
    "customers.update",
    "customers.del",
    "subscriptions.retrieve",
    "subscriptions.create",
    "prices.retrieve",
    "checkout.sessions.create",
    "checkout.sessions.listLineItems",
    "paymentIntents.retrieve",
    "paymentIntents.create",
    "setupIntents.create",
    "ephemeralKeys.create",
    "billingPortal.sessions.create",
] as const;

export type StripeMethod = (typeof STRIPE_METHODS)[number];

export interface FakeStripe {
    client: Stripe;
    calls: StripeCall[];
    /** Answers `method` with `impl` (its return value, or a thrown error). */
    when(method: StripeMethod, impl: (...args: any[]) => unknown): void;
    /** Clears the calls and the answers. */
    reset(): void;
}

export function makeFakeStripe(RealStripe: StripeCtor): FakeStripe {
    const Base = (RealStripe as unknown as { HttpClient: new () => object }).HttpClient;
    class NoNetwork extends Base {
        getClientName() {
            return "no-network";
        }
        makeRequest(): Promise<never> {
            return Promise.reject(new Error("tests: a Stripe request reached the HTTP client"));
        }
    }
    const client = new RealStripe("sk_test_fake", { apiVersion: "2022-11-15", httpClient: new NoNetwork() as never, maxNetworkRetries: 0 });
    const calls: StripeCall[] = [];
    const answers = new Map<string, (...args: any[]) => unknown>();
    for (const method of STRIPE_METHODS) {
        const path = method.split(".");
        const name = path.pop()!;
        const owner = path.reduce((o: any, key) => o[key], client as any);
        owner[name] = async (...args: unknown[]) => {
            calls.push({ method, args: JSON.parse(JSON.stringify(args)) });
            const answer = answers.get(method);
            if (!answer) throw new Error(`tests: no answer for stripe.${method}`);
            return answer(...args);
        };
    }
    return {
        client,
        calls,
        when: (method, impl) => void answers.set(method, impl),
        reset: () => {
            calls.length = 0;
            answers.clear();
        },
    };
}
