import { closeDatabase, db, oauthClient } from "@central-identity/db";
import { and, eq, sql } from "drizzle-orm";

export const oidcScopes = ["openid", "email", "profile"];
export const userInfoClaimScopes: Readonly<Record<string, string | undefined>> = {
  name: "profile",
  given_name: "profile",
  family_name: "profile",
  picture: "profile",
  email: "email",
  email_verified: "email",
};

type ClientApproval = { scopes: string[]; approvedUserInfoClaims: string[] };

export const legacyUserInfoApproval: ClientApproval = {
  scopes: oidcScopes,
  approvedUserInfoClaims: Object.keys(userInfoClaimScopes),
};

export function parseOAuthClientApproval(scopeList: string, claimList: string): ClientApproval {
  const scopes = [...new Set(scopeList.trim().split(/\s+/))];
  const approvedUserInfoClaims = [...new Set(claimList.trim().split(/\s+/).filter(Boolean))];
  if (!scopes.includes("openid") || scopes.some((scope) => !oidcScopes.includes(scope))) {
    throw new Error("OIDC client scopes must include openid and may include email or profile");
  }
  for (const claim of approvedUserInfoClaims) {
    const scope = userInfoClaimScopes[claim];
    if (!scope || !scopes.includes(scope)) {
      throw new Error(`UserInfo claim is unknown or outside the approved scopes: ${claim}`);
    }
  }
  return { scopes, approvedUserInfoClaims };
}

export async function updateOAuthClientApproval(clientId: string, approval: ClientApproval) {
  try {
    const [client] = await db.update(oauthClient)
      .set({ ...approval, updatedAt: new Date() })
      .where(and(
        eq(oauthClient.clientId, clientId),
        eq(oauthClient.skipConsent, true),
        sql`${oauthClient.disabled} is not true`,
      ))
      .returning({ clientId: oauthClient.clientId });
    if (!client) throw new Error("Approved, enabled OAuth client was not found");
  } finally {
    await closeDatabase();
  }
}

export function allowedOAuthCallback(url: URL, production = process.env.NODE_ENV === "production" || process.env.TEST_PRODUCTION === "true") {
  return url.protocol === "https:" || (!production && url.protocol === "http:" && url.hostname === "localhost");
}

export function validateOAuthRedirectURIs(redirectURIs: string[], production = process.env.NODE_ENV === "production" || process.env.TEST_PRODUCTION === "true") {
  if (redirectURIs.length < 1 || redirectURIs.length > 2) {
    throw new Error("OAuth clients require one sign-in callback and at most one recovery callback");
  }
  const callbacks = redirectURIs.map((uri) => new URL(uri));
  if (
    new Set(redirectURIs).size !== redirectURIs.length ||
    callbacks.some((url, index) =>
      !allowedOAuthCallback(url, production) || url.origin + url.pathname !== redirectURIs[index] ||
      url.search || url.hash || url.username || url.password
    ) ||
    callbacks.some((url) => url.origin !== callbacks[0].origin)
  ) {
    throw new Error("OAuth callbacks must be exact HTTPS URIs (or localhost HTTP in development) on one origin without query, fragment, or credentials");
  }
}

export async function provisionOAuthClient(
  clientName: string,
  emailPrefix: string,
  redirectURIs: string[],
  approval: ClientApproval,
) {
  validateOAuthRedirectURIs(redirectURIs);
  // Dynamic import is required so this privilege is set before auth initializes.
  process.env.OIDC_CLIENT_PROVISIONING = "true";
  const { auth } = await import("./auth");
  const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:8080";

  try {
    const context = await auth.$context;
    const user = await context.internalAdapter.createUser({
      name: `Temporary ${clientName} OAuth provisioner`,
      email: `${emailPrefix}-${crypto.randomUUID()}@example.invalid`,
      emailVerified: true,
    }, { method: "email-password" });
    try {
      const password = crypto.randomUUID() + crypto.randomUUID();
      const passwordHash = await context.password.hash(password);
      await context.internalAdapter.linkAccount({
        userId: user.id,
        providerId: "credential",
        accountId: user.id,
        password: passwordHash,
      });
      const signIn = await auth.handler(new Request(`${baseURL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseURL },
        body: JSON.stringify({ email: user.email, password }),
      }));
      if (!signIn.ok) throw new Error(`Temporary operator sign-in failed (${signIn.status})`);
      const sessionCookie = signIn.headers.getSetCookie()
        .find((cookie) => cookie.includes("session_token="))
        ?.split(";", 1)[0];
      if (!sessionCookie) throw new Error("Temporary operator sign-in did not return a session cookie");

      const client = await auth.api.adminCreateOAuthClient({
        headers: new Headers({ cookie: sessionCookie }),
        body: {
          client_name: clientName,
          // Better Auth classifies HTTP loopback callbacks as native even for a server-side confidential client.
          application_type: redirectURIs[0].startsWith("http://localhost:") ? "native" : "web",
          redirect_uris: redirectURIs,
          token_endpoint_auth_method: "client_secret_basic",
          grant_types: ["authorization_code"],
          response_types: ["code"],
          scope: approval.scopes.join(" "),
          require_pkce: true,
          client_secret_expires_at: 0,
          skip_consent: false,
        },
      });
      if (!client.client_id || !client.client_secret) {
        throw new Error("OAuth client creation did not return one-time client credentials");
      }
      const [registered] = await db.update(oauthClient)
        .set({ ...approval, userId: null, skipConsent: true, updatedAt: new Date() })
        .where(and(eq(oauthClient.clientId, client.client_id), eq(oauthClient.userId, user.id)))
        .returning({ clientId: oauthClient.clientId });
      if (!registered) throw new Error("OAuth client was not approved and detached from its temporary owner");
      console.log(JSON.stringify({ clientId: client.client_id, clientSecret: client.client_secret, redirectURIs }, null, 2));
    } finally {
      await context.internalAdapter.deleteUserSessions(user.id);
      await context.internalAdapter.deleteAccounts(user.id);
      await context.internalAdapter.deleteUser(user.id);
    }
  } finally {
    await closeDatabase();
  }
}
