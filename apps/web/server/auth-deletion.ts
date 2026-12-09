import "server-only";
import { betterAuth } from "better-auth";
import type { Pool } from "pg";
import { authPersistence } from "./auth-schema.ts";
import { getEnv } from "./env.ts";

export function createAuthDeletion(pool: Pool) {
  const { authOrigin, authSecret } = getEnv();
  const auth = betterAuth({
    appName: "LifeInbox", baseURL: authOrigin, secret: authSecret,
    ...authPersistence(pool), logger: { disabled: true },
  });
  return async (subject: string) => {
    // Use the same Better Auth operation as its delete-user endpoint, after app cleanup is authorized.
    const { internalAdapter } = await auth.$context;
    await internalAdapter.deleteUser(subject);
  };
}
