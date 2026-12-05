import { db, profileChangeAudit } from "@central-identity/db";
import { and, eq, lte } from "drizzle-orm";
import { auditLifetimeMs } from "./userinfo-access-audit";

export async function recordProfileChange(
  userId: string,
  event: "display_name_changed" | "email_changed" | "avatar_uploaded" | "avatar_removed",
  database: Pick<typeof db, "insert"> = db,
) {
  const createdAt = new Date();
  await database.insert(profileChangeAudit).values({
    id: crypto.randomUUID(),
    actor: userId,
    subject: userId,
    event,
    createdAt,
    expiresAt: new Date(createdAt.getTime() + auditLifetimeMs),
  });
}

export function purgeExpiredProfileChangeAudit(database: Pick<typeof db, "delete">, now = new Date()) {
  return database.delete(profileChangeAudit).where(and(
    eq(profileChangeAudit.held, false),
    lte(profileChangeAudit.expiresAt, now),
  ));
}
