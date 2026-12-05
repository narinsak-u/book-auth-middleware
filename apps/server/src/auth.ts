import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { createHash } from "node:crypto";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth, getCurrentAdapter } from "better-auth";
import { parseAccessTokenAuthorization } from "better-auth/oauth2";
import { jwt, username } from "better-auth/plugins";
import { createEmailSender } from "./email";
import { db } from "@central-identity/db";
import * as schema from "@central-identity/db/schema";
import { eq } from "drizzle-orm";
import { allowCredentialSignup } from "./enrollment-invitation";
import { allowedOAuthCallback, oidcScopes } from "./provision-oauth-client";
import { auditAndFilterUserInfo, hashOAuthToken } from "./userinfo-access-audit";
import { recordProfileChange } from "./profile-change-audit";
import { profileEmailChange, sendCurrentPasswordReset } from "./profile-email-change";
import { profileIdentityDeletion } from "./profile-identity-deletion";
import { downloadProviderAvatar } from "./provider-avatar";

const enrollmentAvatar = Symbol("enrollment avatar bytes");
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};
const production = process.env.NODE_ENV === "production";
const testProduction = production && process.env.TEST_PRODUCTION === "true";
const oauthEnabled = !production || testProduction;
const productionRuntime = production && !testProduction;
export const identityDeletionEnabled = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test" || testProduction;
const baseURL = production
  ? required("BETTER_AUTH_URL")
  : process.env.BETTER_AUTH_URL ?? "http://localhost:8080";
export const portalOrigin = new URL(baseURL).origin;
const authSecret = production
  ? required("BETTER_AUTH_SECRET")
  : process.env.BETTER_AUTH_SECRET ?? "local-only-secret-change-before-deployment-32chars";
if (production) {
  if (baseURL !== `https://${required("AUTH_DOMAIN")}`) {
    throw new Error("BETTER_AUTH_URL must match https://AUTH_DOMAIN");
  }
  required("DATABASE_URL");
}
const googleClientId = testProduction ? required("GOOGLE_CLIENT_ID") : !production ? process.env.GOOGLE_CLIENT_ID : undefined;
const googleClientSecret = testProduction ? required("GOOGLE_CLIENT_SECRET") : !production ? process.env.GOOGLE_CLIENT_SECRET : undefined;
const githubClientId = testProduction ? required("GITHUB_CLIENT_ID") : !production ? process.env.GITHUB_CLIENT_ID : undefined;
const githubClientSecret = testProduction ? required("GITHUB_CLIENT_SECRET") : !production ? process.env.GITHUB_CLIENT_SECRET : undefined;
const sendEmail = createEmailSender(process.env, productionRuntime);

async function identityDisabled(userId: string) {
  const [identity] = await db.select({ disabled: schema.user.disabled }).from(schema.user)
    .where(eq(schema.user.id, userId));
  return identity?.disabled === true;
}

function verificationValue(value: string) {
  if (!value.startsWith("{")) return;
  try {
    return JSON.parse(value);
  } catch {
    // Other verification values need not be JSON. Better Auth validates the code itself.
  }
}

export const auth = betterAuth({
  appName: "Central Identity",
  baseURL,
  secret: authSecret,
  trustedOrigins: [baseURL],
  database: (options) => {
    const config = { provider: "pg", schema, transaction: false } as const;
    const adapter = drizzleAdapter(db, config)(options);
    const create = adapter.create;
    adapter.create = <T extends Record<string, unknown>, R = T>(query: Parameters<typeof create<T, R>>[0]) => {
      const model = query.model;
      const data = query.data as { [enrollmentAvatar]?: Buffer<ArrayBuffer> };
      const avatar = model === "user" ? data[enrollmentAvatar] : undefined;
      if (avatar) {
        return db.transaction(async (tx) => {
          const created = await drizzleAdapter(tx, config)(options).create<T, R>(query);
          if (!created || typeof created !== "object" || !("id" in created) || typeof created.id !== "string") {
            throw new Error("Created user ID is required");
          }
          await tx.insert(schema.userAvatar).values({ userId: created.id, bytes: avatar });
          return created;
        });
      }
      const grant = model === "oauthAccessToken" || model === "oauthRefreshToken";
      const subjectVerification = model === "verification" && identityDeletionEnabled;
      if (model !== "session" && !grant && !subjectVerification) return create(query);
      let userId = query.data.userId;
      if (subjectVerification && typeof query.data.value === "string" && typeof query.data.identifier === "string") {
        const { value, identifier } = query.data;
        if (identifier.startsWith("reset-password:")) userId = value;
        else {
          const parsed = verificationValue(value);
          if (parsed?.type === "authorization_code") userId = parsed.userId;
          else if (identifier.startsWith("auth-state:")) userId = parsed?.link?.userId;
        }
      }
      if (typeof userId !== "string") {
        if (model === "session") throw new Error("Session user ID is required");
        return create(query);
      }
      return db.transaction(async (tx) => {
        const [identity] = await tx.select({ disabled: schema.user.disabled }).from(schema.user)
          .where(eq(schema.user.id, userId)).for("share");
        if (!identity || (!subjectVerification && identity.disabled)) {
          if (model === "session") {
            throw new APIError("UNAUTHORIZED", { code: "FAILED_TO_CREATE_SESSION" });
          }
          if (subjectVerification) throw new APIError("BAD_REQUEST", { message: "Identity is unavailable." });
          throw new APIError("BAD_REQUEST", { error: "invalid_grant" });
        }
        return drizzleAdapter(tx, config)(options).create(query);
      });
    };
    return adapter;
  },
  advanced: {
    useSecureCookies: baseURL.startsWith("https:"),
    ...(!production ? { cookiePrefix: "central-identity" } : {}),
  },
  session: { expiresIn: 7 * 24 * 60 * 60 },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 10,
    customRules: {
      "/sign-up/email": { window: 60, max: 5 },
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-in/username": { window: 60, max: 5 },
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (newUser, endpoint) => {
          const path = endpoint?.request && new URL(endpoint.request.url).pathname;
          if (path === "/api/auth/sign-up/email") {
            const name = newUser.name.trim();
            if (!name) return false;
            const allowed = await allowCredentialSignup({
              productionRuntime,
              newUser,
              invitationToken: endpoint?.request?.headers.get("x-enrollment-invitation"),
              consumeInvitation: async (token, email) => {
                const adapter = await getCurrentAdapter(endpoint!.context.adapter);
                const now = new Date();
                const invitation = await adapter.update({
                  model: "enrollmentInvitation",
                  where: [
                    { field: "tokenHash", value: createHash("sha256").update(token).digest("hex") },
                    { field: "email", value: email.trim().toLowerCase() },
                    { field: "expiresAt", operator: "gt", value: now },
                    { field: "consumedAt", value: null },
                  ],
                  update: { consumedAt: now },
                });
                return Boolean(invitation);
              },
            });
            if (allowed === false) return false;
            return { data: { name, image: null } };
          }
          if (newUser.email && newUser.emailVerified) {
            const provider = endpoint?.path === "/callback/:id" ? endpoint.params?.id : undefined;
            const bytes = endpoint?.request && (provider === "google" || provider === "github") &&
              typeof newUser.image === "string" && newUser.image
              ? await downloadProviderAvatar(provider, newUser.image)
              : undefined;
            return { data: { name: newUser.name.trim(), image: null, [enrollmentAvatar]: bytes } };
          }
          return false;
        },
      },
    },
  },
  ...(oauthEnabled ? {
    account: { accountLinking: { enabled: true, disableImplicitLinking: true, allowDifferentEmails: true } },
  } : {}),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    resetPasswordTokenExpiresIn: 60 * 60,
    sendResetPassword: sendCurrentPasswordReset(sendEmail),
  },
  emailVerification: {
    sendOnSignUp: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: "Verify your Central Identity email",
        text: `Verify your email address: ${url}`,
      });
    },
  },
  socialProviders: {
    ...(oauthEnabled && googleClientId && googleClientSecret ? {
      google: {
        clientId: googleClientId,
        clientSecret: googleClientSecret,
        overrideUserInfoOnSignIn: false,
        mapProfileToUser: (profile) => ({ name: typeof profile.name === "string" ? profile.name.trim() : "" }),
      },
    } : {}),
    ...(oauthEnabled && githubClientId && githubClientSecret ? {
      github: {
        clientId: githubClientId,
        clientSecret: githubClientSecret,
        scope: ["read:user", "user:email"],
        overrideUserInfoOnSignIn: false,
        mapProfileToUser: (profile) => ({ name: typeof profile.name === "string" ? profile.name.trim() : "" }),
      },
    } : {}),
  },
  plugins: [
    jwt(),
    profileEmailChange(sendEmail, baseURL),
    ...(identityDeletionEnabled ? [profileIdentityDeletion(baseURL)] : []),
    {
      id: "central-profile",
      hooks: {
        before: [{
          matcher: ({ path }) => path === "/update-user",
          handler: createAuthMiddleware(async (ctx) => {
            if (Object.keys(ctx.body).some((key) => key !== "name")) {
              throw new APIError("BAD_REQUEST", { message: "Only your display name can be edited." });
            }
            if (!("name" in ctx.body)) return;
            const name = typeof ctx.body.name === "string" ? ctx.body.name.trim() : "";
            if (!name) throw new APIError("BAD_REQUEST", { message: "Choose a display name." });
            ctx.body.name = name;
          }),
        }],
        after: [{
          matcher: ({ path, body }) => path === "/update-user" && typeof body?.name === "string",
          handler: createAuthMiddleware(async (ctx) => {
            if (isAPIError(ctx.context.returned)) return;
            const session = ctx.context.session;
            if (!session || session.user.name === ctx.body.name) return;
            const userId = session.user.id;
            await db.transaction(async (tx) => {
              const [identity] = await tx.select({ id: schema.user.id }).from(schema.user)
                .where(eq(schema.user.id, userId)).for("share");
              if (identity) await recordProfileChange(userId, "display_name_changed", tx);
            });
          }),
        }],
      },
    },
    {
      id: "approved-oauth-clients",
      hooks: {
        before: [{
          matcher: ({ path }) => path === "/oauth2/authorize" || path === "/oauth2/token",
          handler: createAuthMiddleware(async (ctx) => {
            const authorization = ctx.headers?.get("authorization");
            let basicClientId: string | undefined;
            if (authorization?.split(/\s+/, 1)[0].toLowerCase() === "basic") {
              try {
                const encodedCredentials = authorization.match(/^Basic\s+([A-Za-z0-9+/]+={0,2})$/i)?.[1];
                if (!encodedCredentials) throw new Error("Invalid Basic credentials");
                const credentials = atob(encodedCredentials);
                const separator = credentials.indexOf(":");
                if (separator < 0) throw new Error("Invalid Basic credentials");
                basicClientId = new URLSearchParams(`client_id=${credentials.slice(0, separator)}`).get("client_id") || undefined;
                if (!basicClientId) throw new Error("Invalid Basic credentials");
              } catch {
                throw new APIError("UNAUTHORIZED", { message: "OAuth client credentials are invalid" });
              }
            }
            const isTokenRequest = ctx.path === "/oauth2/token";
            const formClientId = isTokenRequest ? ctx.body?.client_id : undefined;
            if (basicClientId && formClientId !== undefined && formClientId !== basicClientId) {
              throw new APIError("UNAUTHORIZED", { message: "OAuth client credentials are invalid" });
            }
            const clientId = isTokenRequest
              ? basicClientId ?? formClientId
              : ctx.query?.client_id ?? ctx.body?.client_id ?? basicClientId;
            if (typeof clientId !== "string") return;
            const client = await ctx.context.adapter.findOne<{
              disabled: boolean | null;
              skipConsent: boolean | null;
            }>({
              model: "oauthClient",
              where: [{ field: "clientId", value: clientId }],
            });
            if (!client || client.disabled || client.skipConsent !== true) {
              throw new APIError("UNAUTHORIZED", { message: "OAuth client is not approved" });
            }
          }),
        }, {
          matcher: ({ path }) => path === "/oauth2/token",
          handler: createAuthMiddleware(async (ctx) => {
            const { grant_type, code, refresh_token } = ctx.body ?? {};
            let userId: string | undefined;
            if (grant_type === "authorization_code" && typeof code === "string") {
              const [grant] = await db.select({ value: schema.verification.value })
                .from(schema.verification).where(eq(schema.verification.identifier, hashOAuthToken(code))).limit(1);
              const value = grant && verificationValue(grant.value);
              if (value?.type === "authorization_code" && typeof value.userId === "string") userId = value.userId;
            } else if (grant_type === "refresh_token" && typeof refresh_token === "string") {
              const [grant] = await db.select({ userId: schema.oauthRefreshToken.userId })
                .from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.token, hashOAuthToken(refresh_token)));
              userId = grant?.userId;
            }
            if (userId && await identityDisabled(userId)) {
              throw new APIError("BAD_REQUEST", { error: "invalid_grant" });
            }
          }),
        }],
        after: [{
          matcher: ({ path }) => path === "/oauth2/userinfo",
          handler: createAuthMiddleware(async (ctx) => {
            const claims: unknown = ctx.context.returned;
            if (isAPIError(claims)) return;
            const authorization = parseAccessTokenAuthorization(ctx.headers?.get("authorization"));
            const token = authorization?.token ??
              (ctx.request?.method === "POST" ? ctx.body?.access_token : undefined);
            if (typeof token !== "string" || !claims || typeof claims !== "object" ||
                !("sub" in claims) || typeof claims.sub !== "string") {
              throw new APIError("UNAUTHORIZED", { error: "invalid_token" });
            }
            const userInfo = await auditAndFilterUserInfo(
              token, claims, claims.sub, authorization?.scheme === "Bearer" ? portalOrigin : undefined,
            ).catch(() => {
              console.error("UserInfo approval or audit query failed");
              throw new APIError("INTERNAL_SERVER_ERROR", { error: "server_error" });
            });
            if (!userInfo) throw new APIError("UNAUTHORIZED", { error: "invalid_token" });
            return ctx.json(userInfo);
          }),
        }],
      },
    },
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/oauth/consent",
      postLogin: {
        page: "/",
        consentReferenceId: () => undefined,
        shouldRedirect: async ({ user }) => !user.name.trim(),
      },
      scopes: oidcScopes,
      storeTokens: { hash: async (token) => hashOAuthToken(token) },
      // Native loopback defaults allow any port; these RPs require exact registered callbacks.
      validateRedirectUri: (uri, registeredUris) =>
        registeredUris.includes(uri) && allowedOAuthCallback(new URL(uri)),
      clientPrivileges: async ({ action }) =>
        action === "create" && process.env.OIDC_CLIENT_PROVISIONING === "true",
    }),
    username({
      minUsernameLength: 3,
      maxUsernameLength: 30,
      usernameValidator: (value) => {
        const normalized = value.toLowerCase();
        return /^[a-z0-9_]+$/.test(normalized) &&
          !["admin", "api", "auth", "root", "support", "www"].includes(normalized);
      },
    }),
  ],
});
