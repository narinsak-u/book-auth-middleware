import { createHash } from "node:crypto";
import { db, oauthAccessToken, oauthClient, session, user, userAvatar, userInfoAccessAudit } from "@central-identity/db";
import { and, eq, exists, gt, isNull, lte, or, sql } from "drizzle-orm";
import { userInfoClaimScopes } from "./provision-oauth-client";

export const auditLifetimeMs = 90 * 24 * 60 * 60 * 1000;
export const picturePath = "/api/auth/oauth2/picture";

// Keep Better Auth's default stored hash so already-issued grants remain usable.
export function hashOAuthToken(token: string) {
  return createHash("sha256").update(token).digest("base64url");
}

type GrantTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function currentUserInfoGrant(tx: GrantTransaction, token: string, subject: string, now: Date) {
  // Take the identity lock before the grant and client locks, as erasure does.
  const [identity] = await tx.select({ id: user.id }).from(user)
    .where(and(eq(user.id, subject), eq(user.disabled, false))).for("share");
  if (!identity) return;
  const [grant] = await tx.select({
    clientId: oauthClient.clientId,
    approvedScopes: oauthClient.scopes,
    approvedClaims: oauthClient.approvedUserInfoClaims,
    scopes: oauthAccessToken.scopes,
    confirmation: oauthAccessToken.confirmation,
  }).from(oauthAccessToken)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthAccessToken.clientId))
    .where(and(
      eq(oauthAccessToken.token, hashOAuthToken(token)),
      eq(oauthAccessToken.userId, subject),
      gt(oauthAccessToken.expiresAt, now),
      isNull(oauthAccessToken.revoked),
      or(isNull(oauthAccessToken.sessionId), exists(tx.select({ id: session.id }).from(session)
        .where(and(eq(session.id, oauthAccessToken.sessionId), gt(session.expiresAt, now))))),
      eq(oauthClient.skipConsent, true),
      sql`${oauthClient.disabled} is not true`,
    ))
    .for("share");
  const approvedScopes = grant?.approvedScopes;
  if (!approvedScopes || !grant.scopes.includes("openid") ||
      grant.scopes.some((scope) => !approvedScopes.includes(scope))) return;
  return {
    ...grant,
    pictureAllowed: grant.confirmation === null && grant.scopes.includes("profile") && grant.approvedClaims.includes("picture"),
  };
}

export async function auditAndFilterUserInfo(token: string, claims: object, subject: string, bearerOrigin?: string) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const grant = await currentUserInfoGrant(tx, token, subject, now);
    if (!grant) return;
    const userInfo: Record<string, unknown> = { sub: subject };
    for (const [claim, value] of Object.entries(claims)) {
      if (claim === "picture") continue;
      const scope = userInfoClaimScopes[claim];
      if (scope && grant.scopes.includes(scope) && grant.approvedClaims.includes(claim)) userInfo[claim] = value;
    }
    if (bearerOrigin && grant.pictureAllowed) {
      const [avatar] = await tx.select({ userId: userAvatar.userId }).from(userAvatar)
        .where(eq(userAvatar.userId, subject));
      if (avatar) userInfo.picture = new URL(`${picturePath}/${encodeURIComponent(subject)}`, bearerOrigin).href;
    }
    await tx.insert(userInfoAccessAudit).values({
      id: crypto.randomUUID(),
      clientId: grant.clientId,
      subject,
      scopes: grant.scopes,
      createdAt: now,
      expiresAt: new Date(now.getTime() + auditLifetimeMs),
    });
    return userInfo;
  });
}

export function readApprovedPicture(token: string, subject: string) {
  return db.transaction(async (tx) => {
    const grant = await currentUserInfoGrant(tx, token, subject, new Date());
    if (!grant) return { status: 401 } as const;
    if (!grant.pictureAllowed) return { status: 403 } as const;
    const [avatar] = await tx.select({ bytes: userAvatar.bytes }).from(userAvatar)
      .where(eq(userAvatar.userId, subject));
    return avatar ? { status: 200, bytes: avatar.bytes } as const : { status: 404 } as const;
  });
}

export function purgeExpiredUserInfoAudit(database: Pick<typeof db, "delete">, now = new Date()) {
  return database.delete(userInfoAccessAudit).where(and(
    eq(userInfoAccessAudit.held, false),
    lte(userInfoAccessAudit.expiresAt, now),
  ));
}
