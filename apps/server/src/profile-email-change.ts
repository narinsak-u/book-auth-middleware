import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getAuthoritativeSessionFromCtx, sensitiveSessionMiddleware } from "better-auth/api";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, like, lt, lte, or } from "drizzle-orm";
import { PostgresError } from "postgres";
import { Schema } from "effect";
import { db } from "@central-identity/db";
import { account, session, user, verification } from "@central-identity/db/schema";
import type { SendEmail } from "./email";
import { recordProfileChange } from "./profile-change-audit";

const providerSchema = Schema.Literal("google", "github");
const methodSchema = Schema.Union(Schema.Literal("credential"), providerSchema);
const secretSchema = Schema.String.pipe(Schema.pattern(/^[\w-]{43}$/));
const pendingFields = { sessionId: Schema.String, email: Schema.String, oldEmail: Schema.String };
const pendingSchema = Schema.Union(
  Schema.Struct({ ...pendingFields, stage: Schema.Literal("verify") }),
  Schema.Struct({ ...pendingFields, stage: Schema.Literal("provider"), provider: providerSchema, verifier: secretSchema }),
);
const readPending = Schema.decodeUnknownSync(Schema.parseJson(pendingSchema));
type Pending = typeof pendingSchema.Type;
const statePrefix = "profile-email-";
const storagePrefix = "profile-email:";
const passwordResetPrefix = "reset-password:";
const newSecret = () => randomBytes(32).toString("base64url");
const pendingId = (userId: string) => storagePrefix + userId;
const pendingKey = (token: string) => storagePrefix + createHash("sha256").update(token).digest("hex");
const pendingMatch = (userId: string, token: string) => and(
  eq(verification.id, pendingId(userId)), eq(verification.identifier, pendingKey(token)), gt(verification.expiresAt, new Date()),
);
const invalidLink = () => new APIError("BAD_REQUEST", { message: "This email verification link is no longer valid for this session." });
const unavailableEmail = () => new APIError("CONFLICT", { message: "Choose a different email address." });
const proofFailed = () => new APIError("FORBIDDEN", { message: "Confirm your identity using your current password or a linked provider." });
const headers = { "cache-control": "no-store" };
const sensitive = { use: [sensitiveSessionMiddleware] };

export function purgeExpiredProfileEmails(now = new Date()) {
  return db.delete(verification).where(and(like(verification.id, `${storagePrefix}%`), lte(verification.expiresAt, now)));
}

const linkedAccounts = (userId: string, provider: string) => and(eq(account.userId, userId), eq(account.providerId, provider));
const eligibleIdentity = (userId: string, email: string) => and(eq(user.id, userId), eq(user.email, email), eq(user.emailVerified, true), eq(user.disabled, false));

export function sendCurrentPasswordReset(sendEmail: SendEmail) {
  return async ({ user: recipient, url, token }: { user: { id: string; email: string }; url: string; token: string }) => {
    // Reset lookup can race with promotion. Recheck under a lock that waits for promotion.
    const [current] = await db.select({ id: user.id }).from(user)
      .where(and(eq(user.id, recipient.id), eq(user.email, recipient.email))).for("share");
    if (!current) {
      await db.delete(verification).where(and(
        eq(verification.value, recipient.id), eq(verification.identifier, passwordResetPrefix + token),
      ));
      return;
    }
    await sendEmail({
      to: recipient.email,
      subject: "Reset your Central Identity password",
      text: `Reset your password using this one-time link: ${url}`,
    });
  };
}

function pendingValue(token: string, pending: Pending) {
  return {
    identifier: pendingKey(token),
    value: JSON.stringify(pending),
    expiresAt: new Date(Date.now() + (pending.stage === "provider" ? 5 : 30) * 60_000),
  };
}

async function savePending(userId: string, token: string, pending: Pending) {
  const value = pendingValue(token, pending);
  await db.transaction(async (tx) => {
    const [identity] = await tx.select({ id: user.id }).from(user)
      .where(eligibleIdentity(userId, pending.oldEmail)).for("share");
    if (!identity) throw proofFailed();
    await tx.insert(verification).values({ id: pendingId(userId), ...value, createdAt: new Date() })
      .onConflictDoUpdate({ target: verification.id, set: value });
  });
}

async function checkAddress(email: string, userId: string, oldEmail: string) {
  const [[identity], [occupied]] = await Promise.all([
    db.select({ id: user.id }).from(user).where(eligibleIdentity(userId, oldEmail)),
    db.select({ id: user.id }).from(user).where(eq(user.email, email)),
  ]);
  if (!identity) throw proofFailed();
  if (occupied) throw unavailableEmail();
}

export function profileEmailChange(sendEmail: SendEmail, baseURL: string) {
  async function sendVerification(email: string, token: string) {
    const url = new URL("/sign-in", baseURL);
    url.hash = `verifyEmail=${token}`;
    try {
      await sendEmail({
        to: email,
        subject: "Verify your new Central Identity email",
        text: `Open this link in the browser where you requested the change, then confirm your new email: ${url}`,
      });
    } catch {
      throw new APIError("SERVICE_UNAVAILABLE", { message: "Verification email could not be sent. Try again." });
    }
  }

  return {
    id: "profile-email-change",
    endpoints: {
      profileEmailMethods: createAuthEndpoint("/portal/email-change/methods", { method: "GET", ...sensitive }, async (ctx) => {
        const { user: currentUser, session: current } = ctx.context.session;
        const [identity] = await db.select({ id: user.id }).from(user)
          .where(eligibleIdentity(currentUser.id, currentUser.email));
        if (!identity) throw proofFailed();
        const links = await db.select({ provider: account.providerId, hasPassword: isNotNull(account.password) })
          .from(account).where(and(eq(account.userId, identity.id), or(
            eq(account.providerId, "credential"), lt(account.createdAt, current.createdAt),
          )));
        const configured = ctx.context.socialProviders.map(({ id }) => id);
        const methods = new Set(links.flatMap(({ provider, hasPassword }) =>
          (provider === "credential" && hasPassword) || (Schema.is(providerSchema)(provider) && configured.includes(provider))
            ? [provider] : []));
        return ctx.json({ methods: [...methods] }, { headers });
      }),
      requestProfileEmail: createAuthEndpoint("/portal/email-change/request", {
        method: "POST",
        ...sensitive,
        body: Schema.standardSchemaV1(Schema.Struct({
          email: Schema.String.pipe(Schema.maxLength(320)),
          method: methodSchema,
          password: Schema.optional(Schema.String.pipe(Schema.maxLength(1024))),
        })),
      }, async (ctx) => {
        const { user: identity, session: current } = ctx.context.session;
        const { method, password } = ctx.body;
        const email = ctx.body.email.trim().toLowerCase();
        if (!/^(?:[a-z0-9_'+-]+\.)*[a-z0-9_'+-]*[a-z0-9_+-]@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(email)) {
          throw new APIError("BAD_REQUEST", { message: "Enter a valid email address." });
        }
        const pending = { email, oldEmail: identity.email, sessionId: current.id };
        const token = newSecret();
        if (method === "credential") {
          const [credential] = await db.select({ hash: account.password }).from(account)
            .where(and(linkedAccounts(identity.id, method), isNotNull(account.password))).limit(1);
          if (!credential?.hash || !password || !await ctx.context.password.verify({ hash: credential.hash, password })) throw proofFailed();
          await checkAddress(email, identity.id, identity.email);
          await savePending(identity.id, token, { ...pending, stage: "verify" });
          await sendVerification(email, token);
          return ctx.json({ status: "pending" }, { headers });
        }

        const provider = ctx.context.socialProviders.find(({ id }) => id === method);
        if (!provider) throw proofFailed();
        const [linked] = await db.select({ id: account.id }).from(account)
          .where(and(linkedAccounts(identity.id, method), lt(account.createdAt, current.createdAt))).limit(1);
        if (!linked) throw proofFailed();
        const verifier = newSecret();
        const url = await provider.createAuthorizationURL({
          state: statePrefix + token,
          codeVerifier: verifier,
          redirectURI: `${ctx.context.baseURL}/callback/${method}`,
          // This requests account selection, not fresh provider authentication.
          additionalParams: { prompt: "select_account" },
        });
        await savePending(identity.id, token, { ...pending, stage: "provider", provider: method, verifier });
        return ctx.json({ status: "reauthenticate", url: url.href }, { headers });
      }),
      verifyProfileEmail: createAuthEndpoint("/portal/email-change/verify", {
        method: "POST",
        ...sensitive,
        body: Schema.standardSchemaV1(Schema.Struct({ token: secretSchema })),
      }, async (ctx) => {
        const { user: identity, session: current } = ctx.context.session;
        const change = await db.transaction(async (tx) => {
          const [identityRow] = await tx.select({ email: user.email, disabled: user.disabled, emailVerified: user.emailVerified })
            .from(user).where(eq(user.id, identity.id)).for("update");
          if (!identityRow || identityRow.disabled || !identityRow.emailVerified) throw invalidLink();
          const [row] = await tx.delete(verification).where(pendingMatch(identity.id, ctx.body.token)).returning({ value: verification.value });
          if (!row) throw invalidLink();
          const pending = readPending(row.value);
          if (pending.stage !== "verify" || pending.sessionId !== current.id || pending.oldEmail !== identityRow.email) throw invalidLink();
          const [active] = await tx.select({ id: session.id }).from(session)
            .where(and(eq(session.id, current.id), eq(session.userId, identity.id), gt(session.expiresAt, new Date()))).for("share");
          if (!active) throw invalidLink();
          try {
            await tx.transaction(async (promote) => {
              await promote.update(user).set({ email: pending.email, emailVerified: true }).where(eq(user.id, identity.id));
              await promote.delete(verification).where(and(
                eq(verification.value, identity.id), like(verification.identifier, `${passwordResetPrefix}%`),
              ));
              await recordProfileChange(identity.id, "email_changed", promote);
            });
          } catch (error) {
            if (error instanceof Error && error.cause instanceof PostgresError && error.cause.code === "23505" && error.cause.constraint_name === "user_email_unique") return null;
            throw error;
          }
          return pending;
        });
        if (!change) throw unavailableEmail();
        await sendEmail({
          to: change.oldEmail,
          subject: "Your Central Identity email changed",
          text: "Your Central Identity email was changed. If you did not request this change, contact your Central Identity administrator.",
        }).catch(() => console.error("Central Profile email change notice delivery failed"));
        return ctx.json({ email: change.email }, { headers });
      }),
    },
    hooks: {
      before: [{
        matcher: ({ path, query }) => path === "/callback/:id" && typeof query?.state === "string" && query.state.startsWith(statePrefix),
        handler: createAuthMiddleware(async (ctx) => {
          let result = "failed";
          try {
            const current = await getAuthoritativeSessionFromCtx(ctx);
            const method = ctx.params?.id;
            const state = ctx.query?.state.slice(statePrefix.length);
            const code = ctx.query?.code;
            const provider = ctx.context.socialProviders.find(({ id }) => id === method);
            if (!current || !provider || !Schema.is(secretSchema)(state) || typeof code !== "string" || ctx.query?.error) throw proofFailed();
            const userId = current.user.id;
            const [row] = await db.select({ value: verification.value }).from(verification).where(pendingMatch(userId, state));
            if (!row) throw proofFailed();
            const pending = readPending(row.value);
            if (pending.stage !== "provider" || pending.provider !== method || pending.sessionId !== current.session.id) throw proofFailed();
            const claim = newSecret();
            const [claimed] = await db.update(verification).set({ identifier: pendingKey(claim) })
              .where(pendingMatch(userId, state)).returning({ id: verification.id });
            if (!claimed) throw proofFailed();
            const tokens = await provider.validateAuthorizationCode({
              code,
              codeVerifier: pending.verifier,
              redirectURI: `${ctx.context.baseURL}/callback/${method}`,
            });
            const profile = tokens && await provider.getUserInfo(tokens);
            if (!tokens || !profile) throw proofFailed();
            const subject = await provider.accountSubject({ tokens, profile: profile.data });
            if (!(typeof subject === "string" && subject.trim()) && !Number.isSafeInteger(subject)) throw proofFailed();
            const [linked] = await db.select({ id: account.id }).from(account)
              .innerJoin(session, and(eq(session.userId, account.userId), eq(session.id, current.session.id), gt(session.expiresAt, new Date())))
              .where(and(linkedAccounts(userId, method), eq(account.accountId, String(subject)), lt(account.createdAt, session.createdAt))).limit(1);
            if (!linked) throw proofFailed();
            await checkAddress(pending.email, userId, pending.oldEmail);
            const token = newSecret();
            const [updated] = await db.update(verification)
              .set(pendingValue(token, { stage: "verify", email: pending.email, oldEmail: pending.oldEmail, sessionId: pending.sessionId }))
              .where(pendingMatch(userId, claim)).returning({ id: verification.id });
            if (!updated) throw proofFailed();
            await sendVerification(pending.email, token);
            result = "pending";
          } catch (error) {
            if (!(error instanceof APIError)) console.error("Central Profile provider reauthentication failed");
          }
          throw ctx.redirect(`${baseURL}/?emailChange=${result}`);
        }),
      }],
    },
  } satisfies BetterAuthPlugin;
}
