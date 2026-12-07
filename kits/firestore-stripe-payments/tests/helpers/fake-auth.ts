// The part of the Admin Auth API the kit uses: getUser and
// setCustomUserClaims, over an in-memory user list, with every claims write
// recorded.
export interface FakeUser {
    uid: string;
    email?: string;
    phoneNumber?: string;
    customClaims?: Record<string, unknown>;
}

export class FakeAuth {
    readonly users = new Map<string, FakeUser>();
    readonly claimWrites: Array<{ uid: string; claims: Record<string, unknown> }> = [];

    add(user: FakeUser): void {
        this.users.set(user.uid, { ...user });
    }

    async getUser(uid: string): Promise<FakeUser> {
        const user = this.users.get(uid);
        if (!user) {
            const err = new Error("There is no user record corresponding to the provided identifier.") as Error & { code: string };
            err.code = "auth/user-not-found";
            throw err;
        }
        return { ...user };
    }

    async setCustomUserClaims(uid: string, claims: Record<string, unknown>): Promise<void> {
        const user = await this.getUser(uid);
        this.claimWrites.push({ uid, claims: { ...claims } });
        this.users.set(uid, { ...user, customClaims: { ...claims } });
    }
}
