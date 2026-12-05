import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getAuthoritativeSessionFromCtx, sensitiveSessionMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, like, lt, lte, or, sql } from "drizzle-orm";
import { Schema } from "effect";
import { db } from "@central-identity/db";
import { account, oauthClient, profileChangeAudit, session, subjectTombstone, user, userInfoAccessAudit, verification } from "@central-identity/db/schema";

const providerSchema = Schema.Literal("google", "github");
const methodSchema = Schema.Union(Schema.Literal("credential"), providerSchema);
const secretSchema = Schema.String.pipe(Schema.pattern(/^[\w-]{43}$/));
const challengeOwner = { userId: Schema.String, sessionId: Schema.String };
const challengeSchema = Schema.Union(
  Schema.Struct({ ...challengeOwner, stage: Schema.Literal("provider"), provider: providerSchema, verifier: secretSchema }),
  Schema.Struct({ ...challengeOwner, stage: Schema.Literal("confirm"), method: Schema.Literal("credential", "provider") }),
);
const readChallenge = Schema.decodeUnknownSync(Schema.parseJson(challengeSchema));
type DeletionChallenge = typeof challengeSchema.Type;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const hourMs = 60 * 60 * 1000;
const tombstoneLifetimeMs = (90 * 24 - 1) * hourMs;
const statePrefix = "delete-identity-";
const storagePrefix = "delete-identity:";
const headers = { "cache-control": "no-store" };
const sensitive = { use: [sensitiveSessionMiddleware] };
const newSecret = () => randomBytes(32).toString("base64url");
const challengeId = (userId: string) => storagePrefix + userId;
const challengeKey = (token: string) => storagePrefix + createHash("sha256").update(token).digest("hex");
const challengeMatch = (userId: string, token: string, now: Date) => and(
  eq(verification.id, challengeId(userId)), eq(verification.identifier, challengeKey(token)), gt(verification.expiresAt, now),
);
const proofFailed = () => new APIError("FORBIDDEN", { message: "Confirm your identity with your current password or an eligible linked provider." });
const invalidChallenge = () => new APIError("BAD_REQUEST", { message: "Reauthenticate in this Central SSO Session before confirming deletion." });

function challengeValue(token: string, challenge: DeletionChallenge, now: Date) {
  return { identifier: challengeKey(token), value: JSON.stringify(challenge), expiresAt: new Date(now.getTime() + 5 * 60_000) };
}

async function lockActiveSession(tx: Transaction, userId: string, sessionId: string, now: Date) {
  const [active] = await tx.select({ createdAt: session.createdAt }).from(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId), gt(session.expiresAt, now))).for("share");
  return active;
}

async function saveChallenge(token: string, challenge: DeletionChallenge) {
  await db.transaction(async (tx) => {
    const [identity] = await tx.select({ id: user.id }).from(user)
      .where(and(eq(user.id, challenge.userId), eq(user.disabled, false))).for("share");
    const now = new Date();
    if (!identity || !await lockActiveSession(tx, challenge.userId, challenge.sessionId, now)) throw proofFailed();
    const value = challengeValue(token, challenge, now);
    await tx.insert(verification).values({ id: challengeId(challenge.userId), ...value, createdAt: now })
      .onConflictDoUpdate({ target: verification.id, set: value });
  });
}

export async function purgeExpiredIdentityDeletion(now = new Date()) {
  await db.delete(subjectTombstone).where(lte(subjectTombstone.expiresAt, now));
  await db.delete(verification).where(and(like(verification.id, `${storagePrefix}%`), lte(verification.expiresAt, now)));
}

async function eraseIdentity(userId: string, sessionId: string, token: string) {
  await db.transaction(async (tx) => {
    const [identity] = await tx.select({ email: user.email }).from(user)
      .where(and(eq(user.id, userId), eq(user.disabled, false))).for("update");
    if (!identity || !await lockActiveSession(tx, userId, sessionId, new Date())) throw invalidChallenge();
    const now = new Date();
    const [row] = await tx.select({ value: verification.value }).from(verification).where(challengeMatch(userId, token, now)).for("update");
    if (!row) throw invalidChallenge();
    const challenge = readChallenge(row.value);
    if (challenge.stage !== "confirm" || challenge.userId !== userId || challenge.sessionId !== sessionId) throw invalidChallenge();

    await tx.insert(subjectTombstone).values({
      subject: userId,
      deletedAt: now,
      expiresAt: new Date(now.getTime() + tombstoneLifetimeMs),
    });
    const json = sql`(case when ${verification.value} is json object then ${verification.value}::json end)`;
    await tx.delete(verification).where(or(
      eq(verification.id, challengeId(userId)),
      eq(verification.id, `profile-email:${userId}`),
      eq(verification.identifier, identity.email),
      eq(verification.value, userId),
      sql`${json}->>'userId' = ${userId}`,
      sql`${json}#>>'{link,userId}' = ${userId}`,
    ));
    await tx.delete(userInfoAccessAudit).where(eq(userInfoAccessAudit.subject, userId));
    await tx.delete(profileChangeAudit).where(or(eq(profileChangeAudit.subject, userId), eq(profileChangeAudit.actor, userId)));
    await tx.update(oauthClient).set({ userId: null }).where(eq(oauthClient.userId, userId));
    await tx.delete(user).where(eq(user.id, userId));
  });
}

export function profileIdentityDeletion(baseURL: string) {
  return {
    id: "profile-identity-deletion",
    endpoints: {
      identityDeletionMethods: createAuthEndpoint("/portal/identity-deletion/methods", { method: "GET", ...sensitive }, async (ctx) => {
        const { user: identity, session: current } = ctx.context.session;
        const links = await db.select({ provider: account.providerId, hasPassword: isNotNull(account.password) }).from(account)
          .where(and(eq(account.userId, identity.id), or(eq(account.providerId, "credential"), lt(account.createdAt, current.createdAt))));
        const methods = new Set(links.flatMap(({ provider, hasPassword }) =>
          (provider === "credential" && hasPassword) ||
            (Schema.is(providerSchema)(provider) && ctx.context.socialProviders.some(({ id }) => id === provider)) ? [provider] : []));
        return ctx.json({ methods: [...methods] }, { headers });
      }),
      requestIdentityDeletion: createAuthEndpoint("/portal/identity-deletion/request", {
        method: "POST",
        ...sensitive,
        body: Schema.standardSchemaV1(Schema.Struct({
          method: methodSchema,
          password: Schema.optional(Schema.String.pipe(Schema.maxLength(1024))),
        })),
      }, async (ctx) => {
        const { user: identity, session: current } = ctx.context.session;
        const { method, password } = ctx.body;
        const owner = { userId: identity.id, sessionId: current.id };
        const linked = and(eq(account.userId, identity.id), eq(account.providerId, method));
        const token = newSecret();
        if (method === "credential") {
          const [credential] = await db.select({ hash: account.password }).from(account)
            .where(and(linked, isNotNull(account.password))).limit(1);
          if (!credential?.hash || !password || !await ctx.context.password.verify({ hash: credential.hash, password })) throw proofFailed();
          await saveChallenge(token, { ...owner, stage: "confirm", method });
          return ctx.json({ status: "confirm", token }, { headers });
        }
        const provider = ctx.context.socialProviders.find(({ id }) => id === method);
        if (!provider) throw proofFailed();
        const [preExistingLink] = await db.select({ id: account.id }).from(account)
          .where(and(linked, lt(account.createdAt, current.createdAt))).limit(1);
        if (!preExistingLink) throw proofFailed();
        const verifier = newSecret();
        const url = await provider.createAuthorizationURL({
          state: statePrefix + token,
          codeVerifier: verifier,
          redirectURI: `${ctx.context.baseURL}/callback/${method}`,
          additionalParams: { prompt: "select_account" },
        });
        await saveChallenge(token, { ...owner, stage: "provider", provider: method, verifier });
        return ctx.json({ status: "reauthenticate", url: url.href }, { headers });
      }),
      confirmIdentityDeletion: createAuthEndpoint("/portal/identity-deletion/confirm", {
        method: "POST",
        ...sensitive,
        body: Schema.standardSchemaV1(Schema.Struct({ token: secretSchema, confirmation: Schema.Literal("DELETE CENTRAL IDENTITY") })),
      }, async (ctx) => {
        const { user: identity, session: current } = ctx.context.session;
        await eraseIdentity(identity.id, current.id, ctx.body.token);
        deleteSessionCookie(ctx);
        return ctx.json({ status: "deleted" }, { headers });
      }),
    },
    hooks: {
      before: [{
        matcher: ({ path, query }) => path === "/callback/:id" && typeof query?.state === "string" && query.state.startsWith(statePrefix),
        handler: createAuthMiddleware(async (ctx) => {
          const destination = new URL("/?identityDeletion=failed", baseURL);
          try {
            const current = await getAuthoritativeSessionFromCtx(ctx);
            const method = ctx.params?.id;
            const state = ctx.query?.state.slice(statePrefix.length);
            const code = ctx.query?.code;
            const provider = typeof method === "string" ? ctx.context.socialProviders.find(({ id }) => id === method) : undefined;
            if (!current || typeof method !== "string" || !provider || !Schema.is(secretSchema)(state) || typeof code !== "string" || ctx.query?.error) throw proofFailed();
            const userId = current.user.id;
            const sessionId = current.session.id;
            const claim = newSecret();
            const challenge = await db.transaction(async (tx) => {
              const [identity] = await tx.select({ id: user.id }).from(user)
                .where(and(eq(user.id, userId), eq(user.disabled, false))).for("share");
              const now = new Date();
              if (!identity || !await lockActiveSession(tx, userId, sessionId, now)) throw proofFailed();
              const [row] = await tx.select({ value: verification.value }).from(verification)
                .where(challengeMatch(userId, state, now)).for("update");
              if (!row) throw proofFailed();
              const challenge = readChallenge(row.value);
              if (challenge.stage !== "provider" || challenge.userId !== userId || challenge.provider !== method || challenge.sessionId !== sessionId) throw proofFailed();
              const [claimed] = await tx.update(verification).set({ identifier: challengeKey(claim) })
                .where(challengeMatch(userId, state, now)).returning({ id: verification.id });
              if (!claimed) throw proofFailed();
              return challenge;
            });
            const tokens = await provider.validateAuthorizationCode({
              code,
              codeVerifier: challenge.verifier,
              redirectURI: `${ctx.context.baseURL}/callback/${method}`,
            });
            const profile = tokens && await provider.getUserInfo(tokens);
            if (!tokens || !profile) throw proofFailed();
            const subject = await provider.accountSubject({ tokens, profile: profile.data });
            if (!(typeof subject === "string" && subject.trim()) && !Number.isSafeInteger(subject)) throw proofFailed();
            const token = newSecret();
            await db.transaction(async (tx) => {
              const [identity] = await tx.select({ id: user.id }).from(user)
                .where(and(eq(user.id, userId), eq(user.disabled, false))).for("share");
              const now = new Date();
              const active = identity && await lockActiveSession(tx, userId, sessionId, now);
              if (!active) throw proofFailed();
              const [linked] = await tx.select({ id: account.id }).from(account).where(and(
                eq(account.userId, userId), eq(account.providerId, method), eq(account.accountId, String(subject)),
                lt(account.createdAt, active.createdAt),
              )).limit(1).for("share");
              if (!linked) throw proofFailed();
              const [updated] = await tx.update(verification)
                .set(challengeValue(token, { stage: "confirm", method: "provider", userId, sessionId }, now))
                .where(challengeMatch(userId, claim, now)).returning({ id: verification.id });
              if (!updated) throw proofFailed();
            });
            destination.search = "";
            destination.hash = `confirmDeletion=${token}`;
          } catch (error) {
            if (!(error instanceof APIError)) console.error("Central Identity deletion provider proof failed");
          }
          ctx.setHeader("cache-control", "no-store");
          throw ctx.redirect(destination.href);
        }),
      }],
    },
  } satisfies BetterAuthPlugin;
}
