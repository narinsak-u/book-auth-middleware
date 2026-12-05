import { and, eq, isNull } from "drizzle-orm";
import { closeDatabase, db, oauthAccessToken, oauthRefreshToken, session, user } from "@central-identity/db";

const email = process.env.CENTRAL_IDENTITY_EMAIL;
if (!email) throw new Error("Set CENTRAL_IDENTITY_EMAIL to the exact identity email");

try {
  const identity = await db.transaction(async (tx) => {
    const [identity] = await tx.update(user)
      .set({ disabled: true })
      .where(eq(user.email, email))
      .returning({ id: user.id });
    if (!identity) return undefined;
    await tx.delete(session).where(eq(session.userId, identity.id));
    const revoked = new Date();
    await tx.update(oauthAccessToken).set({ revoked })
      .where(and(eq(oauthAccessToken.userId, identity.id), isNull(oauthAccessToken.revoked)));
    await tx.update(oauthRefreshToken).set({ revoked })
      .where(and(eq(oauthRefreshToken.userId, identity.id), isNull(oauthRefreshToken.revoked)));
    return identity;
  });
  if (!identity) throw new Error("Central Identity was not found");
  console.log("Central Identity disabled. Its Central SSO Sessions ended and revocable OAuth grants were revoked.");
  console.log("Relying Parties still own their Application Sessions. Already-issued signed ID tokens expire normally.");
} finally {
  await closeDatabase();
}
