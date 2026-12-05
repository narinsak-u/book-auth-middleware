import { db, user, userAvatar } from "@central-identity/db";
import { eq } from "drizzle-orm";
import { maxAvatarBytes, normalizeAvatar } from "./avatar-image";
import { auth, portalOrigin } from "./auth";
import { recordProfileChange } from "./profile-change-audit";

export const portalAvatarPath = "/api/auth/portal/avatar";
export const avatarRequestLimit = maxAvatarBytes + 16 * 1024;
const headers = { "cache-control": "private, no-store" };

export async function profileAvatar(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response(null, { status: 401, headers });
  const userId = session.user.id;
  if (request.method === "GET") {
    const [avatar] = await db.select({ userId: userAvatar.userId }).from(userAvatar).where(eq(userAvatar.userId, userId));
    return Response.json({ hasAvatar: Boolean(avatar) }, { headers });
  }
  if (request.headers.get("origin") !== portalOrigin) return new Response(null, { status: 403, headers });
  if (request.method === "DELETE") {
    const active = await db.transaction(async (tx) => {
      const [identity] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("share");
      if (!identity) return false;
      const removed = await tx.delete(userAvatar).where(eq(userAvatar.userId, userId)).returning({ userId: userAvatar.userId });
      if (removed.length) await recordProfileChange(userId, "avatar_removed", tx);
      return true;
    });
    return new Response(null, { status: active ? 204 : 401, headers });
  }
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "multipart/form-data") {
    return new Response(null, { status: 415, headers });
  }
  const form = await request.formData().catch(() => undefined);
  const file = form?.get("avatar");
  if (!form || !(file instanceof File) || [...form.keys()].length !== 1 || !file.size) {
    return new Response(null, { status: 400, headers });
  }
  if (file.size > maxAvatarBytes) return new Response(null, { status: 413, headers });
  const bytes = await file.arrayBuffer().then((input) => normalizeAvatar(Buffer.from(input), file.type)).catch(() => undefined);
  if (!bytes) return new Response(null, { status: 415, headers });
  const active = await db.transaction(async (tx) => {
    const [identity] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("share");
    if (!identity) return false;
    await tx.insert(userAvatar).values({ userId, bytes }).onConflictDoUpdate({
      target: userAvatar.userId,
      set: { bytes, updatedAt: new Date() },
    });
    await recordProfileChange(userId, "avatar_uploaded", tx);
    return true;
  });
  return new Response(null, { status: active ? 204 : 401, headers });
}
