import { describe, expect, spyOn, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import * as schema from "@central-identity/db/schema";
import { createEmailSender } from "./email";
import { profileEmailChange, sendCurrentPasswordReset } from "./profile-email-change";
import { profileIdentityDeletion, purgeExpiredIdentityDeletion } from "./profile-identity-deletion";

import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { purgeExpiredUserInfoAudit, readApprovedPicture } from "./userinfo-access-audit";
import { purgeExpiredProfileChangeAudit } from "./profile-change-audit";

const provider = process.env.TEST_PROVIDER_URL;
const mailpit = process.env.TEST_MAILPIT_URL;
const relyingPartyClientId = process.env.TEST_RP_CLIENT_ID;
const relyingPartyRedirectUri = process.env.TEST_RP_REDIRECT_URI;
const retargetProvider = process.env.TEST_RETARGET_PROVIDER_URL;
const retargetDatabase = process.env.TEST_RETARGET_DATABASE_URL;
const retargetTarget = process.env.TEST_RETARGET_TARGET;
const retargetClientId = process.env.TEST_RETARGET_CLIENT_ID;
const retargetClientSecret = process.env.TEST_RETARGET_CLIENT_SECRET;
const oldSignInRedirect = process.env.TEST_RETARGET_OLD_SIGN_IN_REDIRECT_URI;
const oldRecoveryRedirect = process.env.TEST_RETARGET_OLD_RECOVERY_REDIRECT_URI;
const canTestRetarget = Boolean(
  retargetProvider && retargetDatabase && retargetTarget && retargetClientId &&
  retargetClientSecret && oldSignInRedirect && oldRecoveryRedirect,
);
const relyingPartyClientSecret = process.env.TEST_RP_CLIENT_SECRET;
const testUserEmail = process.env.CENTRAL_IDENTITY_TEST_EMAIL;
const testUserPassword = process.env.CENTRAL_IDENTITY_TEST_PASSWORD;
const unapprovedClientId = process.env.TEST_OIDC_UNAPPROVED_CLIENT_ID;
const disableClientId = process.env.TEST_DISABLE_RP_CLIENT_ID;
const disableClientSecret = process.env.TEST_DISABLE_RP_CLIENT_SECRET;
const disableRedirectUri = process.env.TEST_DISABLE_RP_REDIRECT_URI;

test.skipIf(!process.env.DATABASE_URL || !process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET)(
  "imports approved GitHub avatars only at enrollment and requires missing display names for OIDC",
  async () => {
    const { auth, portalOrigin: origin } = await import("./auth");
    const { profileAvatar } = await import("./profile-avatar");
    const sql = postgres(process.env.DATABASE_URL!);
    const suffix = `${crypto.randomUUID()}@example.test`;
    const clientId = crypto.randomUUID();
    const redirectUri = "https://avatar-enrollment.example.test/callback";
    const cdn = "https://avatars.githubusercontent.com";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgmPkfAAI1AZk6JtkQAAAAAElFTkSuQmCC", "base64");
    let profile = { id: 0, name: "", login: "do-not-disclose", email: "", avatar_url: "" };
    let addresses = ["185.199.108.133"];
    const originalFetch = globalThis.fetch;
    const providerFetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "fixture" });
      if (url.href === "https://api.github.com/user") return Response.json(profile);
      if (url.href === "https://api.github.com/user/emails") {
        return Response.json([{ email: profile.email, primary: true, verified: true }]);
      }
      throw new Error(`Unexpected fetch: ${url.origin}`);
    }, { preconnect: originalFetch.preconnect }));
    const resolve = spyOn(dns.Resolver.prototype, "resolve4").mockImplementation(
      (async (_hostname: string) => addresses) as typeof dns.Resolver.prototype.resolve4,
    );
    const get = spyOn(https, "get").mockImplementation(((options: https.RequestOptions, onResponse: (response: IncomingMessage) => void) => {
      expect(options.hostname).toBe("185.199.108.133");
      expect(options.servername).toBe("avatars.githubusercontent.com");
      expect(options.headers).toEqual({ host: "avatars.githubusercontent.com" });
      const path = options.path!;
      const data = path === "/oversized" ? [png, Buffer.alloc(2 * 1024 * 1024)]
        : [path === "/invalid" ? png.subarray(0, 47) : png];
      const stream = Readable.from(data);
      const response = Object.assign(stream, {
        statusCode: path === "/redirect" ? 302 : 200,
        headers: { "content-type": "image/png", ...(path === "/redirect" ? { location: `${cdn}/redirect-target` } : {}) },
      });
      queueMicrotask(() => onResponse(response as unknown as IncomingMessage));
      return new EventEmitter() as ClientRequest;
    }) as typeof https.get);
    const cookies = (response: Response) => response.headers.getSetCookie().map((header) => header.split(";", 1)[0]).join("; ");
    const clientIp = () => `198.51.100.${profile.id % 250 + 1}`;
    const request = (path: string, cookie = "", body?: object | URLSearchParams) => auth.handler(
      new Request(`${origin}/api/auth/${path}`, body ? {
        method: "POST",
        headers: { cookie, origin, "x-forwarded-for": clientIp(), ...(body instanceof URLSearchParams ? {} : { "content-type": "application/json" }) },
        body: body instanceof URLSearchParams ? body : JSON.stringify(body),
      } : { headers: { cookie, origin, "x-forwarded-for": clientIp() } }),
    );
    const session = async (cookie: string) => (await (await request("get-session", cookie)).json()).user;
    const portal = (cookie: string, method = "GET", body?: BodyInit) =>
      profileAvatar(new Request(`${origin}/api/auth/portal/avatar`, { method, headers: { cookie, origin }, body }));
    async function signIn() {
      const start = await request("sign-in/social", "", { provider: "github", callbackURL: "/" });
      expect(start.status).toBe(200);
      const authorization = new URL((await start.json()).url);
      const callback = new URL(authorization.searchParams.get("redirect_uri")!);
      callback.search = new URLSearchParams({ state: authorization.searchParams.get("state")!, code: "fixture" }).toString();
      const response = await auth.handler(new Request(callback, { headers: { cookie: cookies(start), "x-forwarded-for": clientIp() } }));
      expect(new URL(response.headers.get("location")!, origin).pathname).toBe("/");
      return cookies(response);
    }
    try {
      profile = { ...profile, id: Number.parseInt(crypto.randomUUID().slice(0, 8), 16), email: `valid-${suffix}`, avatar_url: `${cdn}/valid` };
      const cookie = await signIn();
      const subject = (await session(cookie)).id;
      expect(await session(cookie)).toMatchObject({ name: "", image: null });
      expect(await (await portal(cookie)).json()).toEqual({ hasAvatar: true });

      await sql`insert into oauth_client (
        id, client_id, skip_consent, scopes, approved_userinfo_claims, redirect_uris, token_endpoint_auth_method, require_pkce
      ) values (${crypto.randomUUID()}, ${clientId}, true, ${["openid", "profile"]}, ${["name", "picture"]}, ${[redirectUri]}, 'none', true)`;
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const query = new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "openid profile",
        state: crypto.randomUUID(), code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      });
      const authorize = async () => {
        const result = await request(`oauth2/authorize?${query}`, cookie);
        return new URL(result.headers.get("location")!, origin);
      };
      const completion = await authorize();
      expect(`${completion.origin}${completion.pathname}`).toBe(`${origin}/`);
      expect(completion.searchParams.has("sig")).toBe(true);
      expect(completion.searchParams.has("code")).toBe(false);
      const continued = await request("oauth2/continue", cookie, { postLogin: true, oauth_query: completion.search.slice(1) });
      const continuation = new URL((await continued.json()).url, origin);
      expect(`${continuation.origin}${continuation.pathname}`).toBe(`${origin}/`);
      expect(continuation.searchParams.has("code")).toBe(false);
      expect((await request("update-user", cookie, { name: "   " })).status).toBe(400);
      expect((await request("update-user", cookie, { name: "Chosen name" })).status).toBe(200);
      const approved = await authorize();
      expect(`${approved.origin}${approved.pathname}`).toBe(redirectUri);
      const token = await request("oauth2/token", "", new URLSearchParams({
        grant_type: "authorization_code", code: approved.searchParams.get("code")!, client_id: clientId,
        redirect_uri: redirectUri, code_verifier: verifier,
      }));
      expect(token.status).toBe(200);
      const { access_token: accessToken } = await token.json();
      const userInfo = () => auth.handler(new Request(`${origin}/api/auth/oauth2/userinfo`, {
        headers: { authorization: `Bearer ${accessToken}` },
      }));
      expect(await (await userInfo()).json()).toEqual({ sub: subject, name: "Chosen name", picture: `${origin}/api/auth/oauth2/picture/${subject}` });
      const picture = await readApprovedPicture(accessToken, subject);
      expect(picture.status === 200 && picture.bytes.toString("ascii", 8, 12)).toBe("WEBP");
      expect((await readApprovedPicture("unapproved-token", subject)).status).toBe(401);
      await sql`update oauth_client set approved_userinfo_claims = '{name}' where client_id = ${clientId}`;
      expect(await (await userInfo()).json()).toEqual({ sub: subject, name: "Chosen name" });
      expect((await readApprovedPicture(accessToken, subject)).status).toBe(403);
      expect((await request("update-user", cookie, { image: `${cdn}/submitted` })).status).toBe(400);
      const uploaded = new FormData();
      uploaded.set("avatar", new File([png], "avatar.png", { type: "image/png" }));
      expect((await portal(cookie, "POST", uploaded)).status).toBe(204);
      expect(await (await portal(cookie)).json()).toEqual({ hasAvatar: true });

      expect((await portal(cookie, "DELETE")).status).toBe(204);
      profile = { ...profile, name: "Changed by provider", avatar_url: `${cdn}/changed` };
      const returning = await signIn();
      expect(await session(returning)).toMatchObject({ id: subject, name: "Chosen name", image: null });
      expect(await (await portal(returning)).json()).toEqual({ hasAvatar: false });

      for (const [label, avatar] of [
        ["arbitrary", "https://example.test/avatar"], ["local", "https://127.0.0.1/avatar"],
        ["wrong-provider", "https://lh3.googleusercontent.com/avatar"],
        ["private", `${cdn}/private`], ["redirect", `${cdn}/redirect`],
        ["oversized", `${cdn}/oversized`], ["invalid", `${cdn}/invalid`],
      ]) {
        addresses = label === "private" ? ["185.199.108.133", "10.0.0.1"] : ["185.199.108.133"];
        profile = { ...profile, id: profile.id + 1, email: `${label}-${suffix}`, avatar_url: avatar };
        const enrolled = await signIn();
        expect(await session(enrolled)).toMatchObject({ email: profile.email, image: null });
        expect(await (await portal(enrolled)).json()).toEqual({ hasAvatar: false });
      }
      expect(resolve.mock.calls.map(([host]) => host)).toEqual(Array(5).fill("avatars.githubusercontent.com"));
      expect(get.mock.calls.map(([options]) => (options as https.RequestOptions).path)).toEqual([
        "/valid", "/redirect", "/oversized", "/invalid",
      ]);
    } finally {
      get.mockRestore();
      resolve.mockRestore();
      providerFetch.mockRestore();
      await sql`delete from userinfo_access_audit where client_id = ${clientId}`;
      await sql`delete from oauth_client where client_id = ${clientId}`;
      await sql`delete from profile_change_audit where subject in (select id from "user" where email like ${`%-${suffix}`})`;
      await sql`delete from "user" where email like ${`%-${suffix}`}`;
      await sql.end();
    }
  }, 15_000,
);

describe.skipIf(!provider)("Central Identity public HTTP behavior", () => {
  test("documents Better Auth account and session operations with safe local examples", async () => {
    const response = await fetch(`${provider}/docs/json`);
    expect(response.status).toBe(200);
    expect(new URL(response.url).origin).toBe(new URL(provider!).origin);
    const document = await response.json() as {
      servers: { url: string }[];
      paths: Record<string, Record<string, {
        summary?: string;
        parameters?: { name: string; in?: string; required?: boolean }[];
        requestBody?: { required?: boolean; content?: { "application/json"?: { example?: Record<string, unknown>; schema?: { required?: string[]; properties?: Record<string, unknown> } } } };
      }>>;
    };
    expect(document.servers.some(({ url }) => url === "/")).toBe(true);
    const paths = document.paths;
    const documentedOperations = [
      ["POST", "/api/auth/sign-up/email", "name", "email", "password"],
      ["POST", "/api/auth/sign-in/email", "email", "password"],
      ["POST", "/api/auth/send-verification-email", "email"],
      ["GET", "/api/auth/verify-email"],
      ["POST", "/api/auth/request-password-reset", "email"],
      ["POST", "/api/auth/reset-password", "newPassword"],
      ["GET", "/api/auth/get-session"],
      ["GET", "/api/auth/list-sessions"],
      ["POST", "/api/auth/sign-out"],
      ["POST", "/api/auth/revoke-session", "token"],
      ["POST", "/api/auth/revoke-sessions"],
    ] as const;
    for (const [method, path, ...fields] of documentedOperations) {
      const operation = paths[path]?.[method.toLowerCase()];
      expect(operation, `${method} ${path}`).toBeDefined();
      if (fields.length) {
        const example = operation?.requestBody?.content?.["application/json"]?.example;
        expect(example, `${method} ${path} example`).toBeDefined();
        for (const field of fields) expect(example).toHaveProperty(field);
        expect(JSON.stringify(example)).toMatch(/example\.invalid|PLACEHOLDER|placeholder/i);
      }
    }
    const resetRequest = paths["/api/auth/request-password-reset"].post;
    expect(resetRequest?.requestBody?.content?.["application/json"]?.schema?.required).toEqual(["email"]);
    expect(resetRequest?.requestBody?.content?.["application/json"]?.schema?.properties).toHaveProperty("redirectTo");
    const reset = paths["/api/auth/reset-password"].post;
    expect(reset?.parameters).toContainEqual(expect.objectContaining({ name: "token", in: "query" }));
    expect(reset?.requestBody?.content?.["application/json"]?.schema?.properties).toHaveProperty("token");
    expect(reset?.requestBody?.content?.["application/json"]?.schema?.required).toEqual(["newPassword"]);
    expect(paths["/api/auth/verify-email"].get?.parameters).toContainEqual(expect.objectContaining({ name: "token", in: "query", required: true }));
    for (const path of ["/api/auth/get-session", "/api/auth/list-sessions", "/api/auth/sign-out", "/api/auth/revoke-session", "/api/auth/revoke-sessions"]) {
      expect(paths[path][Object.keys(paths[path])[0]]?.summary).toContain("Central SSO Session");
    }
    const sessionResponse = await fetch(`${provider}/api/auth/get-session`);
    expect(sessionResponse.status).toBe(200);
    expect(await sessionResponse.json()).toBeNull();
    for (const path of [
      "/api/auth/oauth2/authorize",
      "/api/auth/oauth2/token",
      "/api/auth/.well-known/openid-configuration",
      "/api/auth/sign-in/social",
    ]) expect(paths[path]).toBeUndefined();
  });

  test.skipIf(!mailpit)("requests password resets without disclosing account existence and rejects replay", async () => {
    const username = `recovery_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${crypto.randomUUID()}@example.test`;
    const password = "verified-password-123";
    const signup = await authPost("sign-up/email", {
      name: "Recovery User",
      username,
      email,
      password,
    });
    expect(signup.status).toBe(200);
    const inbox = await fetch(`${mailpit}/api/v1/messages?query=to:${encodeURIComponent(email)}`);
    const verificationMessage = (await inbox.json()).messages[0];
    expect(verificationMessage.Subject).toBe("Verify your Central Identity email");
    const verification = await fetch(`${mailpit}/api/v1/message/${verificationMessage.ID}`);
    const verificationText = (await verification.json()).Text as string;
    expect(verificationText).toContain("Verify your email address:");
    const verificationURL = verificationText.match(/https?:\/\/[^\s<>"]+/)?.[0];
    expect(typeof verificationURL).toBe("string");
    await fetch(verificationURL!, { redirect: "manual" });

    const returnTo = "/sign-in?oauth_query=client_id%3Dtrusted%26sig%3Dsigned";
    const redirectTo = `${provider}/reset-password?returnTo=${encodeURIComponent(returnTo)}`;
    const requestReset = (address: string) => authPost("request-password-reset", {
      email: address,
      redirectTo,
    });
    const existingRequest = await requestReset(email);
    const missingRequest = await requestReset(`${crypto.randomUUID()}@example.test`);
    expect(existingRequest.status).toBe(missingRequest.status);
    expect(await existingRequest.text()).toBe(await missingRequest.text());

    const priorSession = await authPost("sign-in/email", { email, password });
    expect(priorSession.status).toBe(200);
    const sessionCookie = priorSession.headers.get("set-cookie")?.split(";")[0];
    expect(sessionCookie).toContain("session_token=");

    const resetInbox = await fetch(`${mailpit}/api/v1/messages?query=to:${encodeURIComponent(email)}`);
    const resetMessage = (await resetInbox.json()).messages[0];
    expect(resetMessage.Subject).toBe("Reset your Central Identity password");
    const resetMail = await fetch(`${mailpit}/api/v1/message/${resetMessage.ID}`);
    const resetText = (await resetMail.json()).Text as string;
    expect(resetText).toContain("Reset your password using this one-time link:");
    const resetURL = resetText.match(/https?:\/\/[^\s<>"]+/)?.[0];
    const redirect = await fetch(resetURL!, { redirect: "manual" });
    const resetPage = new URL(redirect.headers.get("location")!);
    const token = resetPage.searchParams.get("token");
    if (!token) throw new Error("Password reset email had no token");
    expect(resetPage.searchParams.get("returnTo")).toBe(returnTo);
    expect(resetPage.origin).toBe(provider!);

    const reset = (newPassword: string) => authPost("reset-password", { token, newPassword });
    expect((await reset("new-verified-password-456")).status).toBe(200);
    expect((await reset("replayed-password-789")).status).toBeGreaterThanOrEqual(400);
    const revokedSession = await fetch(`${provider}/api/auth/get-session`, {
      headers: { cookie: sessionCookie! },
    });
    expect(await revokedSession.json()).toBeNull();
    expect((await authPost("sign-in/email", { email, password })).status).toBeGreaterThanOrEqual(400);
    expect((await authPost("sign-in/email", { email, password: "new-verified-password-456" })).status).toBe(200);
  });
  test.skipIf(!mailpit || !process.env.DATABASE_URL)(
    "rejects expired email verification and password reset tokens through public HTTP",
    async () => {
      const database = postgres(process.env.DATABASE_URL!);
      const register = (email: string) => authPost("sign-up/email", {
        name: "Expired Token User",
        username: `expired_${crypto.randomUUID().slice(0, 8)}`,
        email,
        password: "verified-password-123",
      });
      const messageFor = async (email: string) => {
        const inbox = await fetch(`${mailpit}/api/v1/messages?query=to:${encodeURIComponent(email)}`);
        const message = (await inbox.json()).messages[0];
        const response = await fetch(`${mailpit}/api/v1/message/${message.ID}`);
        return (await response.json()).Text as string;
      };

      try {
        const email = `${crypto.randomUUID()}@example.test`;
        expect((await register(email)).status).toBe(200);
        const verificationSecret = process.env.BETTER_AUTH_SECRET ??
          "local-only-secret-change-before-deployment-32chars";
        const unsignedVerificationToken = [
          Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
          Buffer.from(JSON.stringify({
            email,
            exp: Math.floor(Date.now() / 1000) - 1,
          })).toString("base64url"),
        ].join(".");
        const expiredVerificationToken = `${unsignedVerificationToken}.${createHmac("sha256", verificationSecret)
          .update(unsignedVerificationToken)
          .digest("base64url")}`;
        const expiredVerificationURL = new URL("/api/auth/verify-email", provider);
        expiredVerificationURL.searchParams.set("token", expiredVerificationToken);
        expect((await fetch(expiredVerificationURL, { redirect: "manual" })).status)
          .toBeGreaterThanOrEqual(400);
        const freshVerificationURL = (await messageFor(email)).match(/https?:\/\/[^\s<>"]+/)?.[0];
        if (!freshVerificationURL) throw new Error("Verification email had no link");
        await fetch(freshVerificationURL, { redirect: "manual" });
        expect((await authPost("request-password-reset", {
          email,
          redirectTo: `${provider}/reset-password`,
        })).status).toBe(200);
        const resetURL = (await messageFor(email)).match(/https?:\/\/[^\s<>"]+/)?.[0];
        if (!resetURL) throw new Error("Password reset email had no link");
        const resetPage = await fetch(resetURL, { redirect: "manual" });
        const resetLocation = resetPage.headers.get("location");
        if (!resetLocation) throw new Error("Password reset email had no redirect");
        const token = new URL(resetLocation).searchParams.get("token");
        if (!token) throw new Error("Password reset email had no token");
        expect((await database`
          UPDATE verification SET expires_at = NOW() - INTERVAL '1 second'
          WHERE identifier = ${`reset-password:${token}`}
        `).count).toBe(1);
        expect((await authPost("reset-password", {
          token,
          newPassword: "expired-reset-password-456",
        })).status).toBeGreaterThanOrEqual(400);
      } finally {
        await database.end();
      }
    },
  );

  test("rejects invalid reset tokens through the public HTTP API", async () => {
    const response = await authPost("reset-password", {
      token: crypto.randomUUID(),
      newPassword: "new-verified-password-456",
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
  test("rejects unknown OAuth clients at public authorization and token endpoints", async () => {
    const clientId = `unknown-${crypto.randomUUID()}`;
    const authorize = new URL(`${provider}/api/auth/oauth2/authorize`);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: "https://unknown.example.test/callback",
      scope: "openid",
      state: crypto.randomUUID(),
      code_challenge: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      code_challenge_method: "S256",
    }).toString();
    const authorizationResponse = await fetch(authorize, { redirect: "manual" });
    expect(authorizationResponse.status).toBeGreaterThanOrEqual(400);
    expect(await authorizationResponse.text()).toContain("not approved");

    const discovery = await fetch(`${provider}/api/auth/.well-known/openid-configuration`).then((response) => response.json());
    const token = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${clientId}:unknown-secret`)}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: "unknown-client-test-code",
        redirect_uri: "https://unknown.example.test/callback",
      }),
    });
    expect(token.status).toBeGreaterThanOrEqual(400);
    expect(await token.text()).toContain("not approved");
  });
  test.skipIf(!relyingPartyClientId || !relyingPartyRedirectUri?.startsWith("http://localhost:"))(
    "rejects an unregistered localhost callback port",
    async () => {
      const unregistered = new URL(relyingPartyRedirectUri!);
      unregistered.port = "5999";
      const authorize = new URL(`${provider}/api/auth/oauth2/authorize`);
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: relyingPartyClientId!,
        redirect_uri: unregistered.toString(),
        scope: "openid",
        state: crypto.randomUUID(),
        code_challenge: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        code_challenge_method: "S256",
      }).toString();
      const response = await fetch(authorize, { redirect: "manual" });
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("location")!, provider).searchParams.get("error")).toBe("invalid_redirect");
    },
  );


  test.skipIf(!unapprovedClientId)("rejects unapproved OAuth clients at public authorization and token endpoints", async () => {
    const authorize = new URL(`${provider}/api/auth/oauth2/authorize`);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: unapprovedClientId!,
      redirect_uri: "https://unapproved.example.test/callback",
      scope: "openid",
      state: crypto.randomUUID(),
      code_challenge: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      code_challenge_method: "S256",
    }).toString();
    const authorizationResponse = await fetch(authorize, { redirect: "manual" });
    expect(authorizationResponse.status).toBeGreaterThanOrEqual(400);
    expect(await authorizationResponse.text()).toContain("not approved");

    const discovery = await fetch(`${provider}/api/auth/.well-known/openid-configuration`).then((response) => response.json());
    const token = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: unapprovedClientId!,
        code: "unapproved-client-test-code",
        redirect_uri: "https://unapproved.example.test/callback",
      }),
    });
    expect(token.status).toBeGreaterThanOrEqual(400);
    expect(await token.text()).toContain("not approved");
  });

  test("requires a Central SSO Session to edit a display name or read approved client access", async () => {
    const response = await authPost("update-user", { name: "North Star" });
    expect(response.status).toBe(401);
    const disclosure = await fetch(`${provider}/api/auth/portal/approved-clients`);
    expect(disclosure.status).toBe(401);
    expect(disclosure.headers.get("cache-control")).toBe("no-store");
  });

  test.skipIf(process.env.TEST_PROFILE_HTTP !== "true" || !process.env.DATABASE_URL || !mailpit)(
    "edits the signed-in profile, audits the change and discloses current OIDC access",
    async () => {
      const sql = postgres(process.env.DATABASE_URL!);
      const userIds: string[] = [];
      const disclosureClientIds: string[] = [];
      const redirectUri = "https://profile-client.example.test/callback";
      const password = "disposable-profile-password";
      let clientId: string | undefined;
      type Disclosure = {
        clients: {
          name: string;
          claims: { name: boolean; givenName: boolean; familyName: boolean; picture: boolean; email: boolean; emailVerified: boolean };
        }[];
      };

      async function makeUser(name: string) {
        const username = `profile_${crypto.randomUUID().slice(0, 8)}`;
        const email = `${username}@example.test`;
        const response = await authPost("sign-up/email", { name, email, username, password });
        expect(response.status).toBe(200);
        const { user } = await response.json();
        userIds.push(user.id);
        const inbox = await fetch(`${mailpit}/api/v1/messages?query=to:${encodeURIComponent(email)}`);
        const [{ ID }] = (await inbox.json()).messages;
        const mail = await fetch(`${mailpit}/api/v1/message/${ID}`);
        const verification = (await mail.json()).Text.match(/https?:\/\/[^\s<>"]+/)?.[0];
        expect(verification).toBeTruthy();
        await fetch(verification!, { redirect: "manual" });
        return { id: user.id as string, email, username };
      }

      async function signIn(email: string) {
        const response = await authPost("sign-in/email", { email, password });
        expect(response.status).toBe(200);
        return response.headers.get("set-cookie")!.split(";", 1)[0];
      }

      const post = (path: string, cookie: string, body: object) => fetch(`${provider}/api/auth/${path}`, {
        method: "POST",
        headers: { cookie, origin: provider!, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

      const getUser = async (cookie: string) => {
        const response = await fetch(`${provider}/api/auth/get-session`, { headers: { cookie } });
        expect(response.status).toBe(200);
        return (await response.json()).user;
      };

      try {
        const blankSignup = await authPost("sign-up/email", {
          name: " \t\u00a0 ",
          username: `blank_${crypto.randomUUID().slice(0, 8)}`,
          email: `${crypto.randomUUID()}@example.test`,
          password,
        });
        expect(blankSignup.status).toBeGreaterThanOrEqual(400);
        const editor = await makeUser("Original Name");
        const other = await makeUser("Other Person");
        const editorCookie = await signIn(editor.email);
        const otherCookie = await signIn(other.email);
        const normalName = "North Star";
        for (const invalid of [
          { name: " \t\u00a0 " },
          { name: normalName, id: other.id },
          { name: normalName, image: "https://images.example.test/profile.png" },
          { username: "different_handle" },
          { displayUsername: "Different Handle" },
        ]) {
          expect((await post("update-user", editorCookie, invalid)).status).toBe(400);
        }
        expect((await getUser(editorCookie)).name).toBe("Original Name");
        expect((await getUser(otherCookie)).name).toBe("Other Person");
        expect((await post("update-user", editorCookie, { name: `  ${normalName}  ` })).status).toBe(200);
        const updatedName = `${normalName} Updated`;
        expect((await post("update-user", editorCookie, { name: updatedName })).status).toBe(200);

        const freshCookie = await signIn(editor.email);
        const updatedUser = await getUser(freshCookie);
        expect(updatedUser.name).toBe(updatedName);
        expect(updatedUser.username).toBe(editor.username);
        expect(updatedUser.displayUsername).toBe(editor.username);
        const audit = await sql`select * from profile_change_audit where subject = ${editor.id}`;
        expect(audit).toHaveLength(2);
        for (const event of audit) {
          expect(Object.keys(event).sort()).toEqual(["actor", "created_at", "event", "expires_at", "held", "id", "subject"]);
          expect(event.actor).toBe(editor.id);
          expect(event.subject).toBe(editor.id);
          expect(event.event).toBe("display_name_changed");
          expect(event.held).toBe(false);
          expect(event.expires_at.getTime() - event.created_at.getTime()).toBe(90 * 24 * 60 * 60 * 1000);
          expect(Object.values(event)).not.toContain(normalName);
          expect(Object.values(event)).not.toContain(updatedName);
        }
        const heldId = audit[0]!.id;
        const expiredId = audit[1]!.id;
        const now = new Date();
        await sql`update profile_change_audit set expires_at = ${now}, held = (id = ${heldId}) where id in (${heldId}, ${expiredId})`;
        await purgeExpiredProfileChangeAudit(drizzle(sql), now);
        const retainedProfileAudits = await sql`select id from profile_change_audit where subject = ${editor.id}`;
        expect(retainedProfileAudits.map(({ id }) => id)).toEqual([heldId]);

        const fullClientId = `profile-claims-${crypto.randomUUID()}`;
        const subjectOnlyClientId = `subject-only-${crypto.randomUUID()}`;
        const unapprovedClientId = `unapproved-${crypto.randomUUID()}`;
        const disabledClientId = `disabled-${crypto.randomUUID()}`;
        disclosureClientIds.push(fullClientId, subjectOnlyClientId, unapprovedClientId, disabledClientId);
        await sql`insert into oauth_client
          (id, client_id, client_secret, skip_consent, disabled, scopes, approved_userinfo_claims, name, redirect_uris)
          values
          (${crypto.randomUUID()}, ${fullClientId}, 'private-secret-one', true, false, ${["openid", "profile", "email"]}, ${["name", "given_name", "family_name", "picture", "email", "email_verified"]}, 'Book Bidding', ${["https://bidding.example.test/callback"]}),
          (${crypto.randomUUID()}, ${subjectOnlyClientId}, 'private-secret-two', true, false, ${["openid"]}, ${[]}, 'Read in Peace', ${["https://reading.example.test/callback"]}),
          (${crypto.randomUUID()}, ${unapprovedClientId}, 'private-secret-three', false, false, ${["openid", "profile"]}, ${["name"]}, 'Unapproved App', ${["https://unapproved.example.test/callback"]}),
          (${crypto.randomUUID()}, ${disabledClientId}, 'private-secret-four', true, true, ${["openid", "profile"]}, ${["name"]}, 'Disabled App', ${["https://disabled.example.test/callback"]})`;
        const disclosureResponse = await fetch(`${provider}/api/auth/portal/approved-clients`, { headers: { cookie: freshCookie } });
        expect(disclosureResponse.status).toBe(200);
        expect(disclosureResponse.headers.get("cache-control")).toBe("no-store");
        const disclosure: Disclosure = await disclosureResponse.json();
        expect(disclosure.clients).toHaveLength(2);
        expect(disclosure.clients).toContainEqual({
          name: "Book Bidding",
          claims: { name: true, givenName: true, familyName: true, picture: true, email: true, emailVerified: true },
        });
        expect(disclosure.clients).toContainEqual({
          name: "Read in Peace",
          claims: { name: false, givenName: false, familyName: false, picture: false, email: false, emailVerified: false },
        });
        expect(JSON.stringify(disclosure)).not.toContain("private-secret");
        await sql`update oauth_client set scopes = ${["openid", "profile"]}, approved_userinfo_claims = ${["name"]}
          where client_id = ${fullClientId}`;
        const refreshedDisclosure = await fetch(`${provider}/api/auth/portal/approved-clients`, { headers: { cookie: freshCookie } });
        const refreshedClients: Disclosure = await refreshedDisclosure.json();
        expect(refreshedClients.clients).toHaveLength(2);
        expect(refreshedClients.clients.find(({ name }) => name === "Book Bidding")?.claims).toEqual({
          name: true, givenName: false, familyName: false, picture: false, email: false, emailVerified: false,
        });
        const provision = Bun.spawn(["bun", "--no-env-file", `${import.meta.dir}/provision-client.ts`,
          "Profile test", "profile-test", redirectUri], {
          env: { ...process.env, BETTER_AUTH_URL: provider!, OIDC_CLIENT_SCOPES: "openid profile", OIDC_CLIENT_USERINFO_CLAIMS: "name" },
          stdout: "pipe",
          stderr: "ignore",
        });
        const [status, output] = await Promise.all([provision.exited, new Response(provision.stdout).text()]);
        expect(status).toBe(0);
        const client: { clientId: string; clientSecret: string } = JSON.parse(output);
        clientId = client.clientId;
        const verifier = crypto.randomUUID() + crypto.randomUUID();
        const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
        const authorize = new URL(`${provider}/api/auth/oauth2/authorize`);
        const state = crypto.randomUUID();
        authorize.search = new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: redirectUri,
          scope: "openid profile",
          state,
          code_challenge: Buffer.from(challenge).toString("base64url"),
          code_challenge_method: "S256",
        }).toString();
        const authorization = (cookie: string, url = authorize) => fetch(url, {
          headers: { cookie, origin: provider! },
          redirect: "manual",
        });
        const complete = (location: string) => {
          const callback = new URL(location, provider);
          expect(callback.origin + callback.pathname).toBe(redirectUri);
          expect(callback.searchParams.get("state")).toBe(state);
          expect(callback.searchParams.get("error")).toBeNull();
          expect(callback.searchParams.get("code")).toBeTruthy();
          return callback.searchParams.get("code")!;
        };

        const code = complete((await authorization(freshCookie)).headers.get("location")!);
        const token = await fetch(`${provider}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(client.clientSecret)}`)}` },
          body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier }),
        });
        expect(token.status).toBe(200);
        const { access_token } = await token.json();
        const userinfo = await fetch(`${provider}/api/auth/oauth2/userinfo`, {
          headers: { authorization: `Bearer ${access_token}` },
        });
        expect(userinfo.status).toBe(200);
        expect(await userinfo.json()).toEqual({ sub: editor.id, name: updatedName });

        await sql`update "user" set name = '' where id = ${other.id}`;
        const missing = await authorization(otherCookie);
        const portal = new URL(missing.headers.get("location")!, provider);
        expect(portal.origin).toBe(new URL(provider!).origin);
        expect(portal.pathname).toBe("/");
        expect(portal.searchParams.get("code")).toBeNull();
        expect(portal.searchParams.get("sig")).toBeTruthy();
        const silent = new URL(authorize);
        silent.searchParams.set("prompt", "none");
        const error = new URL((await authorization(otherCookie, silent)).headers.get("location")!, provider);
        expect(error.searchParams.get("error")).toBe("interaction_required");
        expect(error.searchParams.get("code")).toBeNull();

        const resume = () => post("oauth2/continue", otherCookie, { postLogin: true, oauth_query: portal.search.slice(1) });
        const premature = await resume();
        expect(premature.status).toBe(200);
        const stillPending = new URL((await premature.json()).url, provider);
        expect(stillPending.origin + stillPending.pathname).toBe(portal.origin + portal.pathname);
        expect(stillPending.searchParams.get("code")).toBeNull();
        expect((await post("update-user", otherCookie, { name: "Paper Owl" })).status).toBe(200);
        const resumed = await resume();
        expect(resumed.status).toBe(200);
        complete((await resumed.json()).url);
      } finally {
        if (clientId) {
          await sql`delete from userinfo_access_audit where client_id = ${clientId}`;
          await sql`delete from oauth_client where client_id = ${clientId}`;
        }
        if (disclosureClientIds.length) {
          await sql`delete from oauth_client where client_id = any(${disclosureClientIds})`;
        }
        if (userIds.length) {
          await sql`delete from profile_change_audit where subject = any(${userIds})`;
          await sql`delete from "user" where id = any(${userIds})`;
        }
        await sql.end();
      }
    },
    20_000,
  );

  test.skipIf(process.env.TEST_PROFILE_HTTP !== "true" || !process.env.DATABASE_URL || !mailpit)(
    "changes a verified profile email only after password proof and same-session verification",
    async () => {
      const sql = postgres(process.env.DATABASE_URL!);
      const userIds: string[] = [];
      const clientId = `profile-email-${crypto.randomUUID()}`;
      const redirectUri = "https://profile-email.example.test/callback";
      const password = "disposable-email-change-password";
      const address = () => `${crypto.randomUUID()}@example.test`;
      const post = (operation: string, cookie: string, body: object, origin = new URL(provider!).origin) =>
        fetch(`${provider}/api/auth/portal/email-change/${operation}`, {
          method: "POST",
          headers: { cookie, origin, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const request = (cookie: string, email: string) => post("request", cookie, { method: "credential", password, email });
      async function mail(email: string, subject: string) {
        const inbox = await fetch(`${mailpit}/api/v1/search?query=to:${encodeURIComponent(email)}`);
        const { messages }: { messages: { ID: string; Subject: string }[] } = await inbox.json();
        const message = messages.find(({ Subject }) => Subject === subject);
        if (!message) throw new Error(`Expected mail with subject: ${subject}`);
        return fetch(`${mailpit}/api/v1/message/${message.ID}`).then((response) => response.json());
      }
      async function verificationToken(email: string) {
        const { Text } = await mail(email, "Verify your new Central Identity email");
        return new URLSearchParams(new URL(Text.match(/https?:\/\/[^\s<>"]+/)[0]).hash.slice(1)).get("verifyEmail");
      }
      async function signIn(identity: { email: string } | { username: string }) {
        const response = await authPost("username" in identity ? "sign-in/username" : "sign-in/email", { ...identity, password });
        expect(response.status).toBe(200);
        return response.headers.get("set-cookie")!.split(";", 1)[0];
      }
      async function makeUser() {
        const email = address();
        const username = `email_${crypto.randomUUID().slice(0, 8)}`;
        const response = await authPost("sign-up/email", { email, username, name: "Email test", password });
        expect(response.status).toBe(200);
        const { user } = await response.json();
        const id: string = user.id;
        userIds.push(id);
        const { Text } = await mail(email, "Verify your Central Identity email");
        await fetch(Text.match(/https?:\/\/[^\s<>"]+/)[0], { redirect: "manual" });
        return { id, email, username, cookie: await signIn({ username }) };
      }
      async function userInfo(cookie: string) {
        const verifier = crypto.randomUUID() + crypto.randomUUID();
        const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
        const url = new URL(`${provider}/api/auth/oauth2/authorize`);
        url.search = new URLSearchParams({
          response_type: "code", client_id: clientId, redirect_uri: redirectUri,
          scope: "openid email", state: crypto.randomUUID(),
          code_challenge: Buffer.from(challenge).toString("base64url"), code_challenge_method: "S256",
        }).toString();
        const authorization = await fetch(url, { headers: { cookie, origin: new URL(provider!).origin }, redirect: "manual" });
        const code = new URL(authorization.headers.get("location")!, provider).searchParams.get("code");
        if (!code) throw new Error(`Profile email authorization returned ${authorization.status}: ${authorization.headers.get("location")}`);
        const response = await fetch(`${provider}/api/auth/oauth2/token`, {
          method: "POST",
          body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier }),
        });
        expect(response.status).toBe(200);
        const { access_token } = await response.json();
        const userinfo = await fetch(`${provider}/api/auth/oauth2/userinfo`, { headers: { authorization: `Bearer ${access_token}` } });
        expect(userinfo.status).toBe(200);
        return userinfo.json();
      }
      try {
        const first = await makeUser();
        const second = await makeUser();
        const otherSession = await signIn({ username: first.username });
        const email = address();
        await sql`insert into oauth_client (
          id, client_id, skip_consent, scopes, approved_userinfo_claims, redirect_uris, token_endpoint_auth_method, require_pkce
        ) values (${crypto.randomUUID()}, ${clientId}, true, ${["openid", "email"]}, ${["email", "email_verified"]}, ${[redirectUri]}, 'none', true)`;
        expect((await post("request", first.cookie, { email, method: "credential" })).status).toBe(403);
        expect((await post("request", first.cookie, { email, method: "credential", password: "incorrect-password" })).status).toBe(403);
        expect((await post("request", first.cookie, { email, method: "credential", password }, "https://untrusted.example.test")).status).toBe(403);
        expect((await request(first.cookie, second.email)).status).toBe(409);

        const expiring = address();
        expect((await request(first.cookie, expiring)).status).toBe(200);
        const expiredToken = await verificationToken(expiring);
        await sql`update verification set expires_at = now() - interval '1 minute' where id = ${`profile-email:${first.id}`}`;
        expect((await post("verify", first.cookie, { token: expiredToken })).status).toBe(400);

        expect((await request(first.cookie, email.toUpperCase())).status).toBe(200);
        const token = await verificationToken(email);
        expect(await userInfo(first.cookie)).toEqual({ sub: first.id, email: first.email, email_verified: true });
        expect((await post("verify", otherSession, { token })).status).toBe(400);
        expect((await post("verify", second.cookie, { token })).status).toBe(400);
        const enteredReset = Promise.withResolvers<void>();
        const finishReset = Promise.withResolvers<void>();
        let pauseReset = false;
        let racedToken: string | undefined;
        const deliveredLinks: string[] = [];
        const send = sendCurrentPasswordReset(async ({ text }) => {
          deliveredLinks.push(text.match(/https?:\/\/[^\s<>"]+/)![0]);
        });
        const resetFixture = betterAuth({
          baseURL: provider,
          secret: "profile-email-reset-fixture-do-not-deploy",
          database: drizzleAdapter(drizzle(sql), { provider: "pg", schema }),
          databaseHooks: { verification: { create: { before: async () => {
            if (!pauseReset) return;
            enteredReset.resolve();
            await finishReset.promise;
          } } } },
          emailAndPassword: { enabled: true, sendResetPassword: (input) => {
            if (pauseReset) racedToken = input.token;
            return send(input);
          } },
        });
        const requestReset = () => resetFixture.handler(new Request(`${provider}/api/auth/request-password-reset`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: first.email, redirectTo: `${provider}/reset-password` }),
        }));
        expect((await requestReset()).status).toBe(200);
        const [resetLink] = deliveredLinks;
        const resetPage = await fetch(resetLink, { redirect: "manual" });
        const resetToken = new URL(resetPage.headers.get("location")!).searchParams.get("token");
        expect(resetToken).toBeTruthy();

        pauseReset = true;
        const racingReset = requestReset();
        try {
          await Promise.race([enteredReset.promise, racingReset.then(() => { throw new Error("Reset did not reach token creation"); })]);
          expect(await (await post("verify", first.cookie, { token })).json()).toEqual({ email });
        } finally {
          finishReset.resolve();
          expect((await racingReset).status).toBe(200);
        }
        expect(racedToken).toBeTruthy();
        expect(deliveredLinks).toHaveLength(1);
        expect((await authPost("reset-password", { token: racedToken, newPassword: "must-not-replace-password" })).status).toBe(400);
        const invalidReset = await fetch(resetLink, { redirect: "manual" });
        expect(new URL(invalidReset.headers.get("location")!).searchParams.get("error")).toBe("INVALID_TOKEN");
        expect((await authPost("reset-password", { token: resetToken, newPassword: "must-not-replace-password" })).status).toBe(400);
        expect((await post("verify", first.cookie, { token })).status).toBe(400);
        const refreshed = await signIn({ email });
        expect(await userInfo(refreshed)).toEqual({ sub: first.id, email, email_verified: true });
        const usernameSignIn = await authPost("sign-in/username", { username: first.username, password });
        expect((await usernameSignIn.json()).user).toMatchObject({ id: first.id, email, username: first.username });
        await mail(first.email, "Your Central Identity email changed");

        const collision = address();
        expect((await request(refreshed, collision)).status).toBe(200);
        const firstToken = await verificationToken(collision);
        expect((await request(second.cookie, collision)).status).toBe(200);
        const secondToken = await verificationToken(collision);
        expect(secondToken).not.toBe(firstToken);
        const results = await Promise.all([
          post("verify", refreshed, { token: firstToken }),
          post("verify", second.cookie, { token: secondToken }),
        ]);
        expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
        const identities = await sql`select id, email, email_verified from "user" where id = any(${userIds})`;
        expect(identities.find(({ id }) => id === first.id)).toEqual({
          id: first.id, email: results[0].ok ? collision : email, email_verified: true,
        });
        expect(identities.find(({ id }) => id === second.id)).toEqual({
          id: second.id, email: results[1].ok ? collision : second.email, email_verified: true,
        });
        const audit = await sql`select * from profile_change_audit where subject = any(${userIds})`;
        expect(audit.map(({ subject }) => subject).sort()).toEqual([first.id, results[0].ok ? first.id : second.id].sort());
        for (const event of audit) {
          expect(event).toMatchObject({ actor: event.subject, event: "email_changed" });
          expect(Object.keys(event).sort()).toEqual(["actor", "created_at", "event", "expires_at", "held", "id", "subject"]);
        }
      } finally {
        await sql`delete from userinfo_access_audit where client_id = ${clientId}`;
        await sql`delete from oauth_client where client_id = ${clientId}`;
        if (userIds.length) {
          await sql`delete from verification where id = any(${userIds.map((id) => `profile-email:${id}`)}) or value = any(${userIds})`;
          await sql`delete from profile_change_audit where subject = any(${userIds})`;
          await sql`delete from "user" where id = any(${userIds})`;
        }
        await sql.end();
      }
    },
    20_000,
  );

  test.skipIf(process.env.TEST_PROFILE_SOCIAL_HTTP !== "true" || !process.env.DATABASE_URL || !mailpit)(
    "checks provider proof for email changes and deletion without linking or accepting matching email",
    async () => {
      const sql = postgres(process.env.DATABASE_URL!);
      const originalFetch = globalThis.fetch;
      const oldEmail = `${crypto.randomUUID()}@example.test`;
      const email = `${crypto.randomUUID()}@example.test`;
      const accountId = Number.parseInt(crypto.randomUUID().slice(0, 8), 16);
      const origin = new URL(provider!).origin;
      const auth = betterAuth({
        baseURL: origin,
        secret: "profile-email-provider-fixture-do-not-deploy",
        database: drizzleAdapter(drizzle(sql), { provider: "pg", schema }),
        account: { accountLinking: { disableImplicitLinking: true, allowDifferentEmails: true } },
        emailAndPassword: { enabled: true },
        socialProviders: { github: { clientId: "fixture", clientSecret: "fixture-secret" } },
        plugins: [profileEmailChange(createEmailSender(process.env, false), origin), profileIdentityDeletion(origin)],
      });
      let exchanges = 0;
      const userIds: string[] = [];
      const fetchSpy = spyOn(globalThis, "fetch");
      fetchSpy.mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.href === "https://github.com/login/oauth/access_token") {
          const params = new URLSearchParams(String(init?.body));
          expect(params.get("code_verifier")).toBeTruthy();
          exchanges++;
          return Response.json({ access_token: params.get("code"), token_type: "bearer" });
        }
        if (url.href === "https://api.github.com/user") {
          const code = new Headers(init?.headers).get("authorization");
          const id = accountId + (code === "Bearer alternate" ? 2 : Number(code === "Bearer mismatch"));
          return Response.json({ id, name: "Provider email test", email: oldEmail });
        }
        if (url.href === "https://api.github.com/user/emails") {
          return Response.json([{ email: oldEmail, primary: true, verified: true }]);
        }
        return originalFetch(input, init);
      }, { preconnect: originalFetch.preconnect }));
      const post = (path: string, body: object, cookie = "") => auth.handler(new Request(`${origin}/api/auth/${path}`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      }));
      const callback = (authorization: URL, cookie: string, code: string) => {
        const url = new URL(authorization.searchParams.get("redirect_uri")!);
        url.search = new URLSearchParams({ code, state: authorization.searchParams.get("state")! }).toString();
        return auth.handler(new Request(url, { headers: { cookie } }));
      };
      const cookies = (response: Response) => response.headers.getSetCookie()
        .map((header) => header.split(";", 1)[0]).join("; ");
      const start = async (cookie: string, targetEmail = email) => {
        const response = await post("portal/email-change/request", { email: targetEmail, method: "github" }, cookie);
        expect(response.status).toBe(200);
        const url = new URL((await response.json()).url);
        expect(url.origin).toBe("https://github.com");
        expect(url.searchParams.get("prompt")).toBe("select_account");
        expect(url.searchParams.get("code_challenge_method")).toBe("S256");
        return url;
      };
      try {
        const signIn = await post("sign-in/social", { provider: "github", callbackURL: "/" });
        const login = await callback(new URL((await signIn.json()).url), cookies(signIn), "matching");
        const cookie = cookies(login);
        const readSession = () => auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }));
        const { user } = await (await readSession()).json();
        const userId: string = user.id;
        userIds.push(userId);
        expect(user.email).toBe(oldEmail);
        const links = await sql`select * from account where user_id = ${userId!}`;
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({ provider_id: "github", account_id: String(accountId) });

        const mismatch = await start(cookie);
        const wrong = await callback(mismatch, cookie, "mismatch");
        expect(new URL(wrong.headers.get("location")!).searchParams.get("emailChange")).toBe("failed");
        const replay = await callback(mismatch, cookie, "matching");
        expect(new URL(replay.headers.get("location")!).searchParams.get("emailChange")).toBe("failed");
        const matching = await start(cookie);
        const noSession = await callback(matching, "", "matching");
        expect(new URL(noSession.headers.get("location")!).searchParams.get("emailChange")).toBe("failed");
        const confirmed = await callback(matching, cookie, "matching");
        expect(new URL(confirmed.headers.get("location")!).searchParams.get("emailChange")).toBe("pending");
        expect(confirmed.headers.getSetCookie().some((header) => header.includes("session_token="))).toBe(false);
        expect((await (await readSession()).json()).user.email).toBe(oldEmail);

        const inbox = await fetch(`${mailpit}/api/v1/search?query=to:${encodeURIComponent(email)}`);
        const { messages } = await inbox.json();
        expect(messages.map(({ Subject }: { Subject: string }) => Subject)).toEqual(["Verify your new Central Identity email"]);
        const { Text } = await fetch(`${mailpit}/api/v1/message/${messages[0].ID}`).then((response) => response.json());
        const token = new URLSearchParams(new URL(Text.match(/https?:\/\/[^\s<>"]+/)[0]).hash.slice(1)).get("verifyEmail");
        const changed = await post("portal/email-change/verify", { token }, cookie);
        expect(await changed.json()).toEqual({ email });
        expect((await (await readSession()).json()).user).toMatchObject({ id: userId, email, emailVerified: true });
        expect(await sql`select * from account where user_id = ${userId!}`).toEqual(links);
        expect(exchanges).toBe(3);

        const credential = {
          name: "Credential email test",
          email: `${crypto.randomUUID()}@example.test`,
          password: "profile-provider-fixture-password",
        };
        const registration = await post("sign-up/email", credential);
        expect(registration.status).toBe(200);
        const credentialId: string = (await registration.json()).user.id;
        userIds.push(credentialId);
        const olderCookie = cookies(registration);
        const methods = (cookie: string) =>
          auth.handler(new Request(`${origin}/api/auth/portal/email-change/methods`, { headers: { cookie } }));
        const link = async (cookie: string) => {
          const response = await post("link-social", { provider: "github", callbackURL: "/" }, cookie);
          expect(response.status).toBe(200);
          const done = await callback(new URL((await response.json()).url), [cookie, cookies(response)].join("; "), "alternate");
          expect(new URL(done.headers.get("location")!, origin).href).toBe(`${origin}/`);
        };
        await sql`update "user" set email_verified = true where id = ${credentialId}`;
        await link(olderCookie);
        expect(await (await methods(olderCookie)).json()).toEqual({ methods: ["credential"] });
        expect((await post("portal/email-change/request", { email, method: "github" }, olderCookie)).status).toBe(403);
        await sql`update account set created_at = session.created_at from session
          where account.user_id = ${credentialId} and account.user_id = session.user_id and account.provider_id = 'github'`;
        expect((await post("portal/email-change/request", { email, method: "github" }, olderCookie)).status).toBe(403);

        const signInAgain = await post("sign-in/email", { email: credential.email, password: credential.password });
        expect(signInAgain.status).toBe(200);
        const newerCookie = cookies(signInAgain);
        const pending = await start(newerCookie, `${crypto.randomUUID()}@example.test`);
        const linkedGitHub = async () => {
          const accounts = await auth.handler(new Request(`${origin}/api/auth/list-accounts`, { headers: { cookie: newerCookie } }));
          return (await accounts.json()).find(({ providerId }: { providerId: string }) => providerId === "github");
        };
        const github = await linkedGitHub();
        expect((await post("unlink-account", { accountId: github.id }, newerCookie)).status).toBe(200);
        await link(newerCookie);
        expect(await linkedGitHub()).toMatchObject({ accountId: github.accountId });
        const replaced = await callback(pending, newerCookie, "alternate");
        expect(new URL(replaced.headers.get("location")!).searchParams.get("emailChange")).toBe("failed");

        const deletionPath = "portal/identity-deletion";
        const deletionMethods = (cookie: string) => auth.handler(new Request(`${origin}/api/auth/${deletionPath}/methods`, { headers: { cookie } }));
        expect(await (await deletionMethods(cookie)).json()).toEqual({ methods: ["github"] });
        expect(await (await deletionMethods(olderCookie)).json()).toEqual({ methods: ["credential"] });
        expect((await post(`${deletionPath}/request`, { method: "github" }, olderCookie)).status).toBe(403);
        const startDeletion = async () => {
          const request = await post(`${deletionPath}/request`, { method: "github" }, cookie);
          expect(request.status).toBe(200);
          return new URL((await request.json()).url);
        };
        const wrongProvider = await startDeletion();
        const wrongAccount = await callback(wrongProvider, cookie, "mismatch");
        expect(new URL(wrongAccount.headers.get("location")!).searchParams.get("identityDeletion")).toBe("failed");
        const replayed = await callback(wrongProvider, cookie, "matching");
        expect(new URL(replayed.headers.get("location")!).searchParams.get("identityDeletion")).toBe("failed");
        const eligible = await startDeletion();
        expect(new URL((await callback(eligible, newerCookie, "matching")).headers.get("location")!).searchParams.get("identityDeletion")).toBe("failed");
        const proved = await callback(eligible, cookie, "matching");
        expect(proved.headers.getSetCookie().some((header) => header.includes("session_token="))).toBe(false);
        expect(await sql`select * from account where user_id = ${userId}`).toEqual(links);
        const proof = new URLSearchParams(new URL(proved.headers.get("location")!).hash.slice(1)).get("confirmDeletion");
        expect(proof).toBeTruthy();
        const confirmedDeletion = await post(`${deletionPath}/confirm`, { token: proof, confirmation: "DELETE CENTRAL IDENTITY" }, cookie);
        expect(confirmedDeletion.status).toBe(200);
        expect(await (await readSession()).json()).toBeNull();
        expect((await sql`select * from account where user_id = ${userId}`).length).toBe(0);
      } finally {
        fetchSpy.mockRestore();
        if (userIds.length) {
          await sql`delete from verification where id = any(${userIds.flatMap((id) => [`profile-email:${id}`, `delete-identity:${id}`])})`;
          await sql`delete from profile_change_audit where subject = any(${userIds})`;
          await sql`delete from subject_tombstone where subject = any(${userIds})`;
          await sql`delete from "user" where id = any(${userIds})`;
        }
        await sql.end();
      }
    },
    10_000,
  );

  test.skipIf(
    !relyingPartyClientId || !relyingPartyRedirectUri || !relyingPartyClientSecret ||
    !testUserEmail || !testUserPassword,
  )(
    "completes approved OAuth authorization and Basic token exchange without consent",
    async () => {
      const signIn = await authPost("sign-in/email", { email: testUserEmail!, password: testUserPassword! });
      expect(signIn.status).toBe(200);
      const signedInUser = (await signIn.json()).user;
      const cookieHeader = signIn.headers.get("set-cookie")!;
      const sessionCookie = cookieHeader.split(";", 1)[0];
      expect(sessionCookie).toContain(provider!.startsWith("http://")
        ? "central-identity.session_token="
        : "better-auth.session_token=");
      expect(/(?:^|;\s*)secure(?:;|$)/i.test(cookieHeader)).toBe(provider!.startsWith("https://"));

      const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
      const codeVerifier = btoa(String.fromCharCode(...verifierBytes))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const challengeBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier)));
      const codeChallenge = btoa(String.fromCharCode(...challengeBytes))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const state = crypto.randomUUID();
      const authorize = new URL(`${provider}/api/auth/oauth2/authorize`);
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: relyingPartyClientId!,
        redirect_uri: relyingPartyRedirectUri!,
        scope: "openid email profile",
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();
      const unregisteredCallback = new URL("/unregistered-callback", relyingPartyRedirectUri!);
      const unregisteredAuthorize = new URL(authorize);
      unregisteredAuthorize.searchParams.set("redirect_uri", unregisteredCallback.href);
      const rejectedAuthorization = await fetch(unregisteredAuthorize, {
        headers: { cookie: sessionCookie!, origin: provider! },
        redirect: "manual",
      });
      expect(rejectedAuthorization.status).toBeGreaterThanOrEqual(300);
      expect(rejectedAuthorization.status).toBeLessThan(500);
      if (rejectedAuthorization.status < 400) {
        const error = new URL(rejectedAuthorization.headers.get("location")!, provider!);
        expect(`${error.origin}${error.pathname}`).toBe(`${provider}/api/auth/error`);
      }
      const authorization = await fetch(authorize, {
        headers: { cookie: sessionCookie!, origin: provider! },
        redirect: "manual",
      });
      expect(authorization.status).toBeGreaterThanOrEqual(300);
      expect(authorization.status).toBeLessThan(400);
      const callback = new URL(authorization.headers.get("location")!);
      expect(`${callback.origin}${callback.pathname}`).toBe(relyingPartyRedirectUri!);
      expect(callback.searchParams.get("state")).toBe(state);
      expect(callback.searchParams.get("error")).toBeNull();
      expect(callback.searchParams.get("code")).toBeTruthy();
      expect(callback.href).not.toContain("/oauth/consent");

      const discovery = await fetch(`${provider}/api/auth/.well-known/openid-configuration`).then((response) => response.json());
      const token = await fetch(discovery.token_endpoint, {
        method: "POST",
        headers: {
          authorization: `Basic ${btoa(`${encodeURIComponent(relyingPartyClientId!)}:${encodeURIComponent(relyingPartyClientSecret!)}`)}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: callback.searchParams.get("code")!,
          redirect_uri: relyingPartyRedirectUri!,
          code_verifier: codeVerifier,
        }),
      });
      expect(token.status).toBe(200);
      const tokenResponse = await token.json();
      const idToken = tokenResponse.id_token as string;
      expect(typeof idToken).toBe("string");
      const idTokenPayload = idToken.split(".")[1];
      if (!idTokenPayload) throw new Error("OIDC token response had no ID token payload");
      const payload = JSON.parse(atob(idTokenPayload.replace(/-/g, "+").replace(/_/g, "/"))) as {
        aud: string | string[];
        iss: string;
        sub: string;
      };
      expect(payload.iss).toBe(discovery.issuer);
      expect(Array.isArray(payload.aud) ? payload.aud : [payload.aud]).toContain(relyingPartyClientId!);
      expect(payload.sub).toBe(signedInUser.id);

      const userinfo = await fetch(discovery.userinfo_endpoint, {
        headers: { authorization: `Bearer ${tokenResponse.access_token}` },
      });
      expect(userinfo.status).toBe(200);
      const user = await userinfo.json();
      expect(user.sub).toBe(signedInUser.id);
      expect(user.email).toBe(signedInUser.email);
    },
  );
  test.skipIf(!process.env.DATABASE_URL || !testUserEmail || !testUserPassword)(
    "enforces live UserInfo approvals and retains only eligible audit metadata",
    async () => {
      const sql = postgres(process.env.DATABASE_URL!);
      const clients: string[] = [];
      const callback = "https://userinfo-client.example.test/callback";
      const runProvisioner = async (args: string[], scopes?: string, claims?: string) => {
        const child = Bun.spawn(["bun", "--no-env-file", `${import.meta.dir}/provision-client.ts`, ...args], {
          env: {
            ...process.env,
            BETTER_AUTH_URL: provider!,
            OIDC_CLIENT_SCOPES: scopes,
            OIDC_CLIENT_USERINFO_CLAIMS: claims,
          },
          stdout: "pipe",
          stderr: "ignore",
        });
        const [status, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
        expect(status).toBe(0);
        return output;
      };
      const provision = async (scopes: string, claims: string) => {
        const client: { clientId: string; clientSecret: string } = JSON.parse(await runProvisioner(
          ["UserInfo test client", "userinfo-test", callback],
          scopes,
          claims,
        ));
        clients.push(client.clientId);
        return client;
      };

      try {
        const discovery = await fetch(`${provider}/api/auth/.well-known/openid-configuration`).then((response) => response.json());
        const signIn = await authPost("sign-in/email", { email: testUserEmail!, password: testUserPassword! });
        expect(signIn.status).toBe(200);
        const { user } = await signIn.json();
        const sessionCookie = signIn.headers.get("set-cookie")!.split(";", 1)[0];
        const issueToken = async (client: { clientId: string; clientSecret: string }, scopes: string) => {
          const verifier = crypto.randomUUID() + crypto.randomUUID();
          const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
          const authorize = new URL(discovery.authorization_endpoint);
          authorize.search = new URLSearchParams({
            response_type: "code",
            client_id: client.clientId,
            redirect_uri: callback,
            scope: scopes,
            claims: JSON.stringify({ userinfo: { email: null, email_verified: null, picture: null } }),
            state: crypto.randomUUID(),
            code_challenge: Buffer.from(challenge).toString("base64url"),
            code_challenge_method: "S256",
          }).toString();
          const authorization = await fetch(authorize, {
            headers: { cookie: sessionCookie, origin: provider! },
            redirect: "manual",
          });
          const location = new URL(authorization.headers.get("location")!, provider!);
          expect(location.origin + location.pathname).toBe(callback);
          expect(location.searchParams.get("error")).toBeNull();
          const code = location.searchParams.get("code");
          if (!code) throw new Error("UserInfo fixture authorization returned no code");
          const response = await fetch(discovery.token_endpoint, {
            method: "POST",
            headers: {
              authorization: `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`)}`,
              "content-type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code,
              redirect_uri: callback,
              code_verifier: verifier,
            }),
          });
          expect(response.status).toBe(200);
          return (await response.json()).access_token as string;
        };
        const getUserInfo = (token: string) => fetch(discovery.userinfo_endpoint, {
          headers: { authorization: `Bearer ${token}` },
        });
        const expectUserInfo = async (request: Promise<Response>, expected: object) => {
          const response = await request;
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual(expected);
        };
        const expectDenied = async (token: string) => {
          const response = await getUserInfo(token);
          expect(response.status).toBeGreaterThanOrEqual(400);
          expect(response.status).toBeLessThan(500);
          expect(await response.json()).not.toHaveProperty("sub");
        };

        const subjectOnly = await provision("openid", "");
        const subjectToken = await issueToken(subjectOnly, "openid");
        await expectUserInfo(getUserInfo(subjectToken), { sub: user.id });

        const nameOnly = await provision("openid profile", "name");
        const nameToken = await issueToken(nameOnly, "openid profile");
        await expectUserInfo(fetch(discovery.userinfo_endpoint, {
          method: "POST",
          body: new URLSearchParams({ access_token: nameToken }),
        }), { sub: user.id, name: user.name });

        await runProvisioner(["--update-approval", nameOnly.clientId, "openid profile", ""]);
        await expectUserInfo(getUserInfo(nameToken), { sub: user.id });
        await runProvisioner(["--update-approval", nameOnly.clientId, "openid", ""]);
        await expectDenied(nameToken);

        await sql`update oauth_client set skip_consent = false where client_id = ${subjectOnly.clientId}`;
        await expectDenied(subjectToken);
        await sql`update oauth_client set skip_consent = true, disabled = true where client_id = ${subjectOnly.clientId}`;
        await expectDenied(subjectToken);
        await sql`delete from oauth_client where client_id = ${subjectOnly.clientId}`;
        await expectDenied(subjectToken);

        await sql`delete from oauth_access_token where client_id = ${nameOnly.clientId}`;
        await expectDenied(nameToken);

        const audit = await sql`
          select * from userinfo_access_audit where client_id = any(${clients})
        `;
        expect(audit.filter((row) => row.client_id === subjectOnly.clientId).map((row) => row.scopes)).toEqual([["openid"]]);
        expect(audit.filter((row) => row.client_id === nameOnly.clientId).map((row) => row.scopes)).toEqual([
          ["openid", "profile"],
          ["openid", "profile"],
        ]);
        const auditValues = audit.flatMap(Object.values);
        for (const value of [subjectToken, nameToken, user.email, user.name, user.image]) {
          if (value) expect(auditValues.includes(value)).toBe(false);
        }
        for (const event of audit) {
          expect(Object.keys(event).sort()).toEqual(["client_id", "created_at", "expires_at", "held", "id", "scopes", "subject"]);
          expect(event.subject).toBe(user.id);
          expect(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(event.id)).toBe(true);
          expect(event.held).toBe(false);
          expect(event.expires_at.getTime() - event.created_at.getTime()).toBe(90 * 24 * 60 * 60 * 1000);
        }

        const heldId = audit.find((row) => row.client_id === subjectOnly.clientId)!.id;
        const expiredId = audit.find((row) => row.client_id === nameOnly.clientId)!.id;
        const now = new Date();
        await sql`
          update userinfo_access_audit set expires_at = ${now}, held = (id = ${heldId})
          where id in (${heldId}, ${expiredId})
        `;
        await purgeExpiredUserInfoAudit(drizzle(sql), now);
        const retained = await sql`select id from userinfo_access_audit where client_id = any(${clients})`;
        expect(retained.map(({ id }) => id).sort()).toEqual(audit.map(({ id }) => id).filter((id) => id !== expiredId).sort());
      } finally {
        if (clients.length) {
          await sql`delete from userinfo_access_audit where client_id = any(${clients})`;
          await sql`delete from oauth_client where client_id = any(${clients})`;
        }
        await sql.end();
      }
    },
    15_000,
  );

  test.skipIf(!process.env.DATABASE_URL || !mailpit)("uploads and privately serves Central Profile avatars", async () => {
    const sql = postgres(process.env.DATABASE_URL!);
    const origin = new URL(provider!).origin;
    const avatarPath = `${origin}/api/auth/portal/avatar`;
    const redirectUri = "https://avatar-client.example.test/callback";
    const clientIds = [crypto.randomUUID(), crypto.randomUUID()];
    const email = `${crypto.randomUUID()}@example.test`;
    const password = "avatar-test-password-123";
    let subject: string | undefined;
    let remoteRequests = 0;
    using remote = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        remoteRequests++;
        return new Response();
      },
    });
    const remoteImage = new URL("/remote.png", remote.url).href;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgmPkfAAI1AZk6JtkQAAAAAElFTkSuQmCC", "base64");
    const image = (data: Uint8Array<ArrayBuffer>) => {
      const form = new FormData();
      form.set("avatar", new File([data], "avatar.png", { type: "image/png" }));
      return form;
    };
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const userInfo = (token: string) => fetch(`${origin}/api/auth/oauth2/userinfo`, { headers: bearer(token) });
    try {
      const signup = await authPost("sign-up/email", {
        email, password, name: "Avatar test", username: `avatar_${crypto.randomUUID().slice(0, 8)}`,
      });
      expect(signup.status).toBe(200);
      const { user } = await signup.json();
      subject = user.id;
      await sql`update "user" set email_verified = true, image = ${remoteImage} where id = ${subject!}`;
      const signIn = await authPost("sign-in/email", { email, password });
      expect(signIn.status).toBe(200);
      const cookie = signIn.headers.get("set-cookie")!.split(";", 1)[0];
      const portal = (method: string, body?: BodyInit, headers?: Record<string, string>) =>
        fetch(avatarPath, { method, headers: { cookie, origin, ...headers }, body });
      async function issueToken(clientId: string, scope: string) {
        const verifier = crypto.randomUUID() + crypto.randomUUID();
        const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
        const authorize = new URL(`${origin}/api/auth/oauth2/authorize`);
        authorize.search = new URLSearchParams({
          response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope,
          state: crypto.randomUUID(), code_challenge: Buffer.from(challenge).toString("base64url"),
          code_challenge_method: "S256",
        }).toString();
        const authorization = await fetch(authorize, { headers: { cookie, origin }, redirect: "manual" });
        const code = new URL(authorization.headers.get("location")!, origin).searchParams.get("code");
        if (!code) throw new Error(`Avatar fixture authorization returned ${authorization.status}: ${authorization.headers.get("location")}`);
        const response = await fetch(`${origin}/api/auth/oauth2/token`, {
          method: "POST",
          body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier }),
        });
        expect(response.status).toBe(200);
        const { access_token }: { access_token: string } = await response.json();
        return access_token;
      }
      const [pictureClient, nameClient] = clientIds;
      for (const [clientId, claims] of [[pictureClient, ["picture"]], [nameClient, ["name"]]] as const) {
        await sql`insert into oauth_client (
          id, client_id, skip_consent, scopes, approved_userinfo_claims, redirect_uris, token_endpoint_auth_method, require_pkce
        ) values (${crypto.randomUUID()}, ${clientId}, true, ${["openid", "profile"]}, ${[...claims]}, ${[redirectUri]}, 'none', true)`;
      }
      const pictureToken = await issueToken(pictureClient, "openid profile");
      const unscopedToken = await issueToken(pictureClient, "openid");
      const nameToken = await issueToken(nameClient, "openid profile");
      expect(await (await userInfo(pictureToken)).json()).toEqual({ sub: subject });
      const urlSubmission = new FormData();
      urlSubmission.set("avatar", remoteImage);
      const oversized = new Uint8Array(2 * 1024 * 1024 + 1);
      oversized.set(png);
      expect((await fetch(avatarPath, { method: "POST", body: image(png) })).status).toBe(401);
      expect((await portal("POST", image(png), { origin: remote.url.origin })).status).toBe(403);
      expect((await portal("POST", JSON.stringify({ avatar: remoteImage }), { "content-type": "application/json" })).status).toBe(415);
      expect((await portal("POST", urlSubmission)).status).toBe(400);
      expect((await portal("POST", image(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")))).status).toBe(415);
      expect((await portal("POST", image(png.subarray(0, 47)))).status).toBe(415);
      expect((await portal("POST", image(oversized))).status).toBe(413);
      expect(await (await portal("GET")).json()).toEqual({ hasAvatar: false });
      expect(await (await userInfo(pictureToken)).json()).toEqual({ sub: subject });
      expect(remoteRequests).toBe(0);

      expect((await portal("POST", image(png))).status).toBe(204);
      expect(await (await portal("GET")).json()).toEqual({ hasAvatar: true });
      const profile = await userInfo(pictureToken);
      expect(profile.status).toBe(200);
      const { picture } = await profile.json();
      const resource = new URL(picture);
      expect(resource.origin).toBe(origin);
      expect(resource.search).toBe("");
      const asset = await fetch(resource, { headers: bearer(pictureToken) });
      expect(asset.status).toBe(200);
      expect(asset.headers.get("cache-control")).toBe("private, no-store");
      expect(asset.headers.get("content-type")).toBe("image/webp");
      const webp = Buffer.from(await asset.arrayBuffer());
      expect(webp.toString("ascii", 0, 4)).toBe("RIFF");
      expect(webp.toString("ascii", 8, 12)).toBe("WEBP");
      expect((await fetch(resource, { headers: { cookie } })).status).toBe(401);
      expect((await fetch(resource, { method: "POST", body: new URLSearchParams({ access_token: pictureToken }) })).status).toBeGreaterThanOrEqual(400);
      expect((await fetch(`${resource}?access_token=${pictureToken}`)).status).toBe(401);
      const bodyTokenInfo = await fetch(`${origin}/api/auth/oauth2/userinfo`, {
        method: "POST",
        body: new URLSearchParams({ access_token: pictureToken }),
      });
      expect(bodyTokenInfo.status).toBe(200);
      expect(await bodyTokenInfo.json()).toEqual({ sub: subject });
      expect(await (await userInfo(nameToken)).json()).toEqual({ sub: subject, name: "Avatar test" });
      expect((await fetch(resource, { headers: bearer(nameToken) })).status).toBe(403);
      expect((await fetch(resource, { headers: bearer(unscopedToken) })).status).toBe(403);
      expect((await fetch(new URL("other-subject", resource), { headers: bearer(pictureToken) })).status).toBe(401);

      await sql`update oauth_client set approved_userinfo_claims = '{}' where client_id = ${pictureClient}`;
      expect(await (await userInfo(pictureToken)).json()).toEqual({ sub: subject });
      expect((await fetch(resource, { headers: bearer(pictureToken) })).status).toBe(403);
      await sql`update oauth_client set approved_userinfo_claims = '{picture}', disabled = true where client_id = ${pictureClient}`;
      expect((await userInfo(pictureToken)).ok).toBe(false);
      expect((await fetch(resource, { headers: bearer(pictureToken) })).status).toBe(401);
      await sql`update oauth_client set disabled = false where client_id = ${pictureClient}`;
      expect((await fetch(resource, { headers: bearer(pictureToken) })).status).toBe(200);

      expect((await portal("DELETE")).status).toBe(204);
      expect((await portal("DELETE")).status).toBe(204);
      expect(await (await portal("GET")).json()).toEqual({ hasAvatar: false });
      expect(await (await userInfo(pictureToken)).json()).toEqual({ sub: subject });
      expect((await fetch(resource, { headers: bearer(pictureToken) })).status).toBe(404);
      await sql`update oauth_access_token set revoked = now() where client_id = ${pictureClient}`;
      expect((await fetch(resource, { headers: bearer(pictureToken) })).status).toBe(401);
      const events = await sql`select * from profile_change_audit where subject = ${subject!}`;
      expect(events.map(({ event }) => event).sort()).toEqual(["avatar_removed", "avatar_uploaded"]);
      for (const event of events) {
        expect(Object.keys(event).sort()).toEqual(["actor", "created_at", "event", "expires_at", "held", "id", "subject"]);
        expect(event.actor).toBe(subject);
        expect(event.held).toBe(false);
        expect(event.expires_at.getTime() - event.created_at.getTime()).toBe(90 * 24 * 60 * 60 * 1000);
      }
    } finally {
      await sql`delete from userinfo_access_audit where client_id = any(${clientIds})`;
      await sql`delete from oauth_client where client_id = any(${clientIds})`;
      if (subject) {
        await sql`delete from profile_change_audit where subject = ${subject}`;
        await sql`delete from "user" where id = ${subject}`;
      }
      await sql.end();
    }
  }, 15_000);

  test.skipIf(!process.env.DATABASE_URL || !mailpit)("disabling one identity revokes its Central sessions and OAuth grants", async () => {
    const sql = postgres(process.env.DATABASE_URL!);
    const origin = new URL(provider!).origin;
    const clientId = crypto.randomUUID();
    const redirectUri = "https://disable-identity.example.test/callback";
    const scopes = ["openid", "profile", "offline_access"];
    const password = "disable-identity-test-password";
    const emails = [crypto.randomUUID(), crypto.randomUUID()].map((id) => `${id}@example.test`);
    const subjectIds: string[] = [];
    const codeIds: string[] = [];
    const clientHeaders = (token: string) => ({ authorization: `Bearer ${token}` });
    const userInfo = (token: string) => fetch(`${origin}/api/auth/oauth2/userinfo`, { headers: clientHeaders(token) });
    const getSession = (cookie: string) => fetch(`${origin}/api/auth/get-session`, { headers: { cookie } });
    const tokenRequest = (grant: Record<string, string>) => fetch(`${origin}/api/auth/oauth2/token`, {
      method: "POST",
      body: new URLSearchParams({ client_id: clientId, ...grant }),
    });
    const refresh = (token: string) => tokenRequest({ grant_type: "refresh_token", refresh_token: token });
    async function authorize(cookie: string) {
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const url = new URL(`${origin}/api/auth/oauth2/authorize`);
      url.search = new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: scopes.join(" "),
        state: crypto.randomUUID(), code_challenge: challenge,
        code_challenge_method: "S256", prompt: "none",
      }).toString();
      const response = await fetch(url, { headers: { cookie, origin }, redirect: "manual" });
      const callback = new URL(response.headers.get("location")!, origin);
      const code = callback.searchParams.get("code");
      if (code) codeIds.push(createHash("sha256").update(code).digest("base64url"));
      return {
        callback,
        exchange: () => tokenRequest({ grant_type: "authorization_code", code: code!, redirect_uri: redirectUri, code_verifier: verifier }),
      };
    }
    async function issueTokens(cookie: string) {
      const authorization = await authorize(cookie);
      expect(authorization.callback.searchParams.get("code")).toBeTruthy();
      const response = await authorization.exchange();
      expect(response.status).toBe(200);
      const tokens: { access_token: string; refresh_token: string } = await response.json();
      expect(tokens.access_token).toBeTruthy();
      expect(tokens.refresh_token).toBeTruthy();
      return tokens;
    }
    async function register(email: string) {
      const signup = await authPost("sign-up/email", {
        email, password, name: "Disable Identity test", username: `disable_${email.slice(0, 8)}`,
      });
      expect(signup.status).toBe(200);
      const { user } = await signup.json();
      subjectIds.push(user.id);
      await sql`update "user" set email_verified = true where id = ${user.id}`;
      const signIn = await authPost("sign-in/email", { email, password });
      expect(signIn.status).toBe(200);
      return { id: user.id, cookie: signIn.headers.get("set-cookie")!.split(";", 1)[0] };
    }
    try {
      await sql`insert into oauth_client (
        id, client_id, skip_consent, scopes, approved_userinfo_claims, redirect_uris, token_endpoint_auth_method, require_pkce
      ) values (${crypto.randomUUID()}, ${clientId}, true, ${scopes}, ${["picture"]}, ${[redirectUri]}, 'none', true)`;
      const target = await register(emails[0]);
      const other = await register(emails[1]);
      const avatar = new FormData();
      avatar.set("avatar", new File([
        Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgmPkfAAI1AZk6JtkQAAAAAElFTkSuQmCC", "base64"),
      ], "avatar.png", { type: "image/png" }));
      const upload = await fetch(`${origin}/api/auth/portal/avatar`, {
        method: "POST", headers: { cookie: target.cookie, origin }, body: avatar,
      });
      expect(upload.status).toBe(204);
      const targetTokens = await issueTokens(target.cookie);
      const otherTokens = await issueTokens(other.cookie);
      const info = await userInfo(targetTokens.access_token);
      expect(info.status).toBe(200);
      const { picture } = await info.json();
      const readPicture = () => fetch(picture, { headers: clientHeaders(targetTokens.access_token) });
      expect((await readPicture()).status).toBe(200);
      const pending = await authorize(target.cookie);
      expect(pending.callback.searchParams.get("code")).toBeTruthy();

      const disable = Bun.spawn(["bun", `${import.meta.dir}/disable-central-identity.ts`], {
        cwd: import.meta.dir, env: { ...process.env, CENTRAL_IDENTITY_EMAIL: emails[0] },
        stdout: "ignore", stderr: "inherit",
      });
      expect(await disable.exited).toBe(0);

      expect((await userInfo(targetTokens.access_token)).status).toBe(401);
      expect((await readPicture()).status).toBe(401);
      expect(await (await getSession(target.cookie)).json()).toBeNull();
      const denied = await authorize(target.cookie);
      expect(denied.callback.searchParams.get("code")).toBeNull();
      expect(denied.callback.searchParams.get("error")).toBe("login_required");
      for (const response of [await pending.exchange(), await refresh(targetTokens.refresh_token)]) {
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "invalid_grant" });
      }
      const signIn = await authPost("sign-in/email", { email: emails[0], password });
      expect(signIn.status).toBe(401);
      expect(signIn.headers.has("set-cookie")).toBe(false);

      expect((await (await getSession(other.cookie)).json()).user.id).toBe(other.id);
      expect(await (await userInfo(otherTokens.access_token)).json()).toMatchObject({ sub: other.id });
      expect((await refresh(otherTokens.refresh_token)).status).toBe(200);
      await issueTokens(other.cookie);
      for (const [grant] of [
        await sql`select revoked from oauth_access_token where user_id = ${target.id}`,
        await sql`select revoked from oauth_refresh_token where user_id = ${target.id}`,
      ]) {
        expect(grant?.revoked).toBeInstanceOf(Date);
      }
    } finally {
      await sql`delete from userinfo_access_audit where client_id = ${clientId}`;
      await sql`delete from oauth_client where client_id = ${clientId}`;
      await sql`delete from verification where identifier = any(${codeIds}) or identifier = any(${emails})`;
      await sql`delete from profile_change_audit where subject = any(${subjectIds})`;
      await sql`delete from "user" where email = any(${emails})`;
      await sql.end();
    }
  }, 15_000);

  test.skipIf(!process.env.DATABASE_URL || !mailpit)("deletes Central Identity only after fresh same-session proof and explicit confirmation", async () => {
    const sql = postgres(process.env.DATABASE_URL!);
    const origin = new URL(provider!).origin;
    const clientId = `identity-deletion-${crypto.randomUUID()}`;
    const redirectUri = "https://identity-deletion.example.test/callback";
    const email = `${crypto.randomUUID()}@example.test`;
    const password = "identity-deletion-test-password";
    const subjectIds: string[] = [];
    const verificationIds: string[] = [];
    const confirmation = "DELETE CENTRAL IDENTITY";
    const path = "portal/identity-deletion";
    const post = (operation: string, cookie: string, body: object) => fetch(`${origin}/api/auth/${operation}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const prove = (cookie: string) => post(`${path}/request`, cookie, { method: "credential", password });
    const confirm = (cookie: string, token: string) => post(`${path}/confirm`, cookie, { token, confirmation });
    const getSession = (cookie: string) => fetch(`${origin}/api/auth/get-session`, { headers: { cookie } }).then((response) => response.json());
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const tokenRequest = (grant: Record<string, string>) => fetch(`${origin}/api/auth/oauth2/token`, {
      method: "POST",
      body: new URLSearchParams({ client_id: clientId, ...grant }),
    });
    async function authorize(cookie: string) {
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const query = new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "openid profile offline_access",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", prompt: "none",
      });
      const response = await fetch(`${origin}/api/auth/oauth2/authorize?${query}`, { headers: { cookie, origin }, redirect: "manual" });
      const code = new URL(response.headers.get("location")!, origin).searchParams.get("code");
      expect(code).toBeTruthy();
      verificationIds.push(createHash("sha256").update(code!).digest("base64url"));
      return () => tokenRequest({ grant_type: "authorization_code", code: code!, redirect_uri: redirectUri, code_verifier: verifier });
    }
    async function register() {
      const registration = await authPost("sign-up/email", {
        email, password, name: "Deletion test", username: `deletion_${crypto.randomUUID().slice(0, 8)}`,
      });
      expect(registration.status).toBe(200);
      const id: string = (await registration.json()).user.id;
      subjectIds.push(id);
      await sql`update "user" set email_verified = true where id = ${id}`;
      return id;
    }
    async function signIn() {
      const response = await authPost("sign-in/email", { email, password });
      expect(response.status).toBe(200);
      return response.headers.get("set-cookie")!.split(";", 1)[0];
    }
    try {
      const id = await register();
      const cookie = await signIn();
      const otherCookie = await signIn();
      const { session: { id: sessionId } } = await getSession(cookie);
      await sql`update session set created_at = now() - interval '7 days' where id = ${sessionId}`;
      await sql`insert into account (id, account_id, provider_id, user_id, created_at, updated_at)
        values (${crypto.randomUUID()}, ${crypto.randomUUID()}, 'github', ${id}, now(), now())`;
      const client = await sql`insert into oauth_client (
        id, client_id, user_id, skip_consent, scopes, approved_userinfo_claims, redirect_uris, token_endpoint_auth_method, require_pkce
      ) values (${crypto.randomUUID()}, ${clientId}, ${id}, true, ${["openid", "profile", "offline_access"]}, ${["picture"]}, ${[redirectUri]}, 'none', true)
      returning client_id, redirect_uris`;
      await sql`insert into oauth_consent (id, client_id, user_id, scopes, created_at, updated_at)
        values (${crypto.randomUUID()}, ${clientId}, ${id}, ${["openid"]}, now(), now())`;

      expect((await getSession(cookie)).user.id).toBe(id);
      expect(await (await fetch(`${origin}/api/auth/${path}/methods`, { headers: { cookie } })).json()).toEqual({ methods: ["credential"] });
      expect((await confirm(cookie, "a".repeat(43))).status).toBe(400);
      expect((await post(`${path}/request`, cookie, { method: "credential", password: "incorrect-password" })).status).toBe(403);
      expect((await post(`${path}/request`, cookie, { method: "github" })).status).toBe(403);

      const avatar = new FormData();
      avatar.set("avatar", new File([
        Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgmPkfAAI1AZk6JtkQAAAAAElFTkSuQmCC", "base64"),
      ], "avatar.png", { type: "image/png" }));
      expect((await fetch(`${origin}/api/auth/portal/avatar`, { method: "POST", headers: { cookie, origin }, body: avatar })).status).toBe(204);
      const exchanged = await (await authorize(cookie))();
      expect(exchanged.status).toBe(200);
      const { access_token, refresh_token } = await exchanged.json();
      expect(refresh_token).toBeTruthy();
      const userInfo = () => fetch(`${origin}/api/auth/oauth2/userinfo`, { headers: bearer(access_token) });
      const info = await userInfo();
      expect(info.status).toBe(200);
      const { picture } = await info.json();
      const readPicture = () => fetch(picture, { headers: bearer(access_token) });
      expect((await readPicture()).status).toBe(200);
      const pending = await authorize(cookie);
      expect((await post("portal/email-change/request", cookie, {
        method: "credential", password, email: `${crypto.randomUUID()}@example.test`,
      })).status).toBe(200);
      expect((await authPost("request-password-reset", { email, redirectTo: `${origin}/reset-password` })).status).toBe(200);
      expect(await sql`select id from verification where value = ${id}`).not.toEqual([]);

      const stale = await prove(cookie);
      expect(stale.status).toBe(200);
      const expired = (await stale.json()).token;
      await sql`update verification set expires_at = now() - interval '1 second' where id = ${`delete-identity:${id}`}`;
      expect((await confirm(cookie, expired)).status).toBe(400);
      const proof = await prove(cookie);
      expect(proof.status).toBe(200);
      const { token } = await proof.json();
      expect((await post(`${path}/confirm`, cookie, { token })).status).toBe(400);
      expect((await post(`${path}/confirm`, cookie, { token, confirmation: "delete" })).status).toBe(400);
      expect((await confirm(otherCookie, token)).status).toBe(400);
      expect((await getSession(cookie)).user.id).toBe(id);
      expect((await confirm(cookie, token)).status).toBe(200);

      expect(await getSession(cookie)).toBeNull();
      expect(await getSession(otherCookie)).toBeNull();
      expect((await authPost("sign-in/email", { email, password })).status).toBe(401);
      expect((await userInfo()).status).toBe(401);
      expect((await readPicture()).status).toBe(401);
      for (const response of [await pending(), await tokenRequest({ grant_type: "refresh_token", refresh_token })]) {
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "invalid_grant" });
      }
      expect((await sql`
        select
          exists(select from "user" where id = ${id}) as profile,
          exists(select from account where user_id = ${id}) as credentials_or_links,
          exists(select from session where user_id = ${id}) as sessions,
          exists(select from user_avatar where user_id = ${id}) as avatar,
          exists(select from oauth_access_token where user_id = ${id}) as access,
          exists(select from oauth_refresh_token where user_id = ${id}) as refresh,
          exists(select from oauth_consent where user_id = ${id}) as consent,
          exists(select from profile_change_audit where subject = ${id}) as profile_audit,
          exists(select from userinfo_access_audit where subject = ${id}) as access_audit,
          exists(select from verification where id = any(${[`delete-identity:${id}`, `profile-email:${id}`]})
            or identifier = any(${verificationIds}) or value = ${id}) as verification
      `).map((row) => ({ ...row }))).toEqual([{
        profile: false, credentials_or_links: false, sessions: false, avatar: false, access: false,
        refresh: false, consent: false, profile_audit: false, access_audit: false, verification: false,
      }]);
      expect(await sql`select client_id, redirect_uris from oauth_client where client_id = ${clientId} and user_id is null`).toEqual(client);

      const [tombstone] = await sql`select * from subject_tombstone where subject = ${id}`;
      expect(tombstone).toEqual({ subject: id, deleted_at: expect.any(Date), expires_at: expect.any(Date) });
      const hour = 60 * 60 * 1000;
      expect(tombstone.expires_at.getTime() - tombstone.deleted_at.getTime()).toBe((90 * 24 - 1) * hour);
      const reEnrolled = await register();
      expect(reEnrolled).not.toBe(id);
      const newCookie = await signIn();
      const accounts = await fetch(`${origin}/api/auth/list-accounts`, { headers: { cookie: newCookie } }).then((response) => response.json());
      expect(accounts.map(({ providerId }: { providerId: string }) => providerId)).toEqual(["credential"]);
      const cutoff = new Date("2000-01-01T00:00:00.000Z");
      await sql`update subject_tombstone set expires_at = ${cutoff}, deleted_at = ${new Date(cutoff.getTime() - (90 * 24 - 1) * hour)}
        where subject = ${id}`;
      await purgeExpiredIdentityDeletion(new Date(cutoff.getTime() - 1));
      expect((await sql`select subject from subject_tombstone where subject = ${id}`).map(({ subject }) => subject)).toEqual([id]);
      await purgeExpiredIdentityDeletion(cutoff);
      expect((await sql`select subject from subject_tombstone where subject = ${id}`).map(({ subject }) => subject)).toEqual([]);
      expect((await getSession(newCookie)).user.id).toBe(reEnrolled);
      expect(await getSession(cookie)).toBeNull();
    } finally {
      await sql`delete from oauth_client where client_id = ${clientId}`;
      await sql`delete from profile_change_audit where subject = any(${subjectIds})`;
      await sql`delete from userinfo_access_audit where subject = any(${subjectIds})`;
      await sql`delete from verification where identifier = any(${verificationIds}) or value = any(${subjectIds})
        or id = any(${subjectIds.flatMap((id) => [`delete-identity:${id}`, `profile-email:${id}`])})`;
      await sql`delete from subject_tombstone where subject = any(${subjectIds})`;
      await sql`delete from "user" where id = any(${subjectIds})`;
      await sql.end();
    }
  }, 20_000);

  test.skipIf(!process.env.DATABASE_URL || !mailpit)("cannot create a Central session while its identity is being disabled", async () => {
    const sql = postgres(process.env.DATABASE_URL!);
    const username = `racing_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${username}@example.test`;
    const password = "disable-identity-race-password";
    const signIn = Promise.withResolvers<Response>();
    try {
      const registration = await authPost("sign-up/email", { email, password, username, name: "Race test" });
      expect(registration.status).toBe(200);
      const { user } = await registration.json();
      await sql`update "user" set email_verified = true where id = ${user.id}`;

      await sql.begin(async (tx) => {
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        await tx`update "user" set disabled = true where id = ${user.id}`;
        await tx`delete from session where user_id = ${user.id}`;
        let responded = false;
        void authPost("sign-in/email", { email, password }).then(signIn.resolve, signIn.reject)
          .finally(() => { responded = true; });

        const deadline = Date.now() + 2_000;
        while (Date.now() < deadline) {
          if (responded) return;
          const [{ blocked }] = await sql`select exists(
            select from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))
          ) as blocked`;
          if (blocked) return;
        }
        throw new Error("Sign-in did not reach the disablement transaction");
      });

      const response = await signIn.promise;
      expect(response.status).toBe(401);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(await sql`select id from session where user_id = ${user.id}`).toHaveLength(0);
    } finally {
      await sql`delete from "user" where email = ${email}`;
      await sql.end();
    }
  }, 10_000);
  test.skipIf(!process.env.DATABASE_URL || !mailpit)("does not issue an OAuth grant when disablement wins an in-flight code exchange", async () => {
    const sql = postgres(process.env.DATABASE_URL!);
    const origin = new URL(provider!).origin;
    const clientId = crypto.randomUUID();
    const redirectUri = "https://disable-race.example.test/callback";
    const email = `${crypto.randomUUID()}@example.test`;
    const password = "disable-identity-token-race-password";
    let userId: string | undefined;
    let codeHash: string | undefined;
    let exchange: Promise<Response> | undefined;
    try {
      const signup = await authPost("sign-up/email", {
        email, password, name: "Disable race test", username: `disablerace_${crypto.randomUUID().slice(0, 8)}`,
      });
      expect(signup.status).toBe(200);
      const { user } = await signup.json();
      const targetUserId: string = user.id;
      userId = targetUserId;
      await sql`update "user" set email_verified = true where id = ${targetUserId}`;
      const signIn = await authPost("sign-in/email", { email, password });
      expect(signIn.status).toBe(200);
      const cookie = signIn.headers.get("set-cookie")!.split(";", 1)[0];
      await sql`insert into oauth_client (
        id, client_id, skip_consent, scopes, approved_userinfo_claims, redirect_uris,
        token_endpoint_auth_method, require_pkce
      ) values (
        ${crypto.randomUUID()}, ${clientId}, true, ${["openid", "profile", "offline_access"]},
        ${["picture"]}, ${[redirectUri]}, 'none', true
      )`;
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const authorizeUrl = new URL(`${origin}/api/auth/oauth2/authorize`);
      authorizeUrl.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "openid profile offline_access",
        state: crypto.randomUUID(),
        code_challenge: challenge,
        code_challenge_method: "S256",
        prompt: "none",
      }).toString();
      const authorization = await fetch(authorizeUrl, { headers: { cookie, origin }, redirect: "manual" });
      expect(authorization.status).toBeGreaterThanOrEqual(300);
      expect(authorization.status).toBeLessThan(400);
      const code = new URL(authorization.headers.get("location")!, origin).searchParams.get("code");
      expect(code).toBeTruthy();
      codeHash = createHash("sha256").update(code!).digest("base64url");

      await sql.begin(async (tx) => {
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        await tx`update "user" set disabled = true where id = ${targetUserId}`;
        await tx`delete from session where user_id = ${targetUserId}`;
        let responded = false;
        exchange = fetch(`${origin}/api/auth/oauth2/token`, {
          method: "POST",
          body: new URLSearchParams({
            client_id: clientId,
            grant_type: "authorization_code",
            code: code!,
            redirect_uri: redirectUri,
            code_verifier: verifier,
          }),
        });
        void exchange.then(() => { responded = true; }, () => { responded = true; });
        const deadline = Date.now() + 2_000;
        while (Date.now() < deadline) {
          if (responded) throw new Error("Token exchange completed without waiting for disablement");
          const [{ blocked }] = await sql`select exists(
            select from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))
          ) as blocked`;
          if (blocked) return;
        }
        throw new Error("Token exchange did not reach the disablement lock");
      });

      const response = await exchange!;
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_grant" });
      expect(await sql`select id from oauth_access_token where user_id = ${targetUserId}`).toHaveLength(0);
      expect(await sql`select id from oauth_refresh_token where user_id = ${targetUserId}`).toHaveLength(0);
    } finally {
      if (codeHash) await sql`delete from verification where identifier = ${codeHash}`;
      await sql`delete from oauth_client where client_id = ${clientId}`;
      if (userId) {
        await sql`delete from profile_change_audit where subject = ${userId}`;
        await sql`delete from "user" where id = ${userId}`;
      }
      await sql.end();
    }
  }, 10_000);

  test.skipIf(
    !disableClientId || !disableClientSecret || !disableRedirectUri ||
    !relyingPartyClientId || !relyingPartyRedirectUri || !relyingPartyClientSecret ||
    !testUserEmail || !testUserPassword,
  )("disabling one client rejects old and new OIDC requests without ending the Central SSO Session or affecting another client", async () => {
    const signIn = await authPost("sign-in/email", { email: testUserEmail!, password: testUserPassword! });
    expect(signIn.status).toBe(200);
    const sessionCookie = signIn.headers.get("set-cookie")?.split(";", 1)[0];
    expect(sessionCookie).toContain("session_token=");
    const verifier = crypto.randomUUID() + crypto.randomUUID();
    const challenge = btoa(String.fromCharCode(...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const discovery = await fetch(`${provider}/api/auth/.well-known/openid-configuration`).then((response) => response.json());
    const authorize = async (clientId: string, redirectUri: string) => {
      const url = new URL(`${provider}/api/auth/oauth2/authorize`);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "openid email profile",
        state: crypto.randomUUID(),
        code_challenge: challenge,
        code_challenge_method: "S256",
      }).toString();
      return fetch(url, { headers: { cookie: sessionCookie!, origin: provider! }, redirect: "manual" });
    };
    const unknownDisable = Bun.spawn(["bun", `${import.meta.dir}/disable-client.ts`, `unknown-${crypto.randomUUID()}`], {
      cwd: import.meta.dir,
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await unknownDisable.exited).not.toBe(0);
    const beforeDisable = await authorize(disableClientId!, disableRedirectUri!);
    expect(beforeDisable.status).toBeGreaterThanOrEqual(300);
    expect(beforeDisable.status).toBeLessThan(400);
    const pendingCode = new URL(beforeDisable.headers.get("location")!).searchParams.get("code");
    expect(pendingCode).toBeTruthy();

    const disabled = Bun.spawn(["bun", `${import.meta.dir}/disable-client.ts`, disableClientId!], {
      cwd: import.meta.dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode] = await Promise.all([
      disabled.exited,
      new Response(disabled.stdout).text(),
      new Response(disabled.stderr).text(),
    ]);
    expect(exitCode).toBe(0);

    const token = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${encodeURIComponent(disableClientId!)}:${encodeURIComponent(disableClientSecret!)}`)}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: pendingCode!,
        redirect_uri: disableRedirectUri!,
        code_verifier: verifier,
      }),
    });
    expect(token.status).toBeGreaterThanOrEqual(400);
    expect(await token.text()).toContain("not approved");

    const afterDisable = await authorize(disableClientId!, disableRedirectUri!);
    expect(afterDisable.status).toBeGreaterThanOrEqual(400);
    expect(await afterDisable.text()).toContain("not approved");
    const session = await fetch(`${provider}/api/auth/get-session`, { headers: { cookie: sessionCookie! } });
    expect(session.status).toBe(200);
    expect((await session.json()).user).toBeTruthy();

    const otherAuthorization = await authorize(relyingPartyClientId!, relyingPartyRedirectUri!);
    expect(otherAuthorization.status).toBeGreaterThanOrEqual(300);
    expect(otherAuthorization.status).toBeLessThan(400);
    const otherCallback = new URL(otherAuthorization.headers.get("location")!);
    expect(otherCallback.searchParams.get("code")).toBeTruthy();
    expect(otherCallback.searchParams.get("error")).toBeNull();
    const otherToken = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${encodeURIComponent(relyingPartyClientId!)}:${encodeURIComponent(relyingPartyClientSecret!)}`)}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: otherCallback.searchParams.get("code")!,
        redirect_uri: relyingPartyRedirectUri!,
        code_verifier: verifier,
      }),
    });
    expect(otherToken.status).toBe(200);
    expect((await otherToken.json()).access_token).toBeTruthy();
  });

  test("rejects malformed Basic token credentials as an authentication error", async () => {
    const discovery = await fetch(`${provider}/api/auth/.well-known/openid-configuration`).then((response) => response.json());
    const token = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: {
        authorization: "Basic !!!",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code: "malformed-basic-test" }),
    });
    expect(token.status).toBe(401);
    expect(await token.text()).toContain("OAuth client credentials are invalid");
  });


async function authPost(path: string, body: object) {
  return fetch(`${provider}/api/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

  test("accepts open credential registration and rejects duplicate usernames", async () => {
    const username = `person_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${crypto.randomUUID()}@example.test`;
    const signup = await authPost("sign-up/email", {
      name: "Registration User",
      username,
      email,
      password: "verified-password-123",
    });
    expect(signup.status).toBe(200);

    const duplicate = await authPost("sign-up/email", {
      name: "Second User",
      username: username.toUpperCase(),
      email: `${crypto.randomUUID()}@example.test`,
      password: "verified-password-123",
    });
    expect(duplicate.status).toBeGreaterThanOrEqual(400);
  });

  test.skipIf(!mailpit)("verifies open registration before username and email sign-in", async () => {
    const username = `person_${crypto.randomUUID().slice(0, 8)}`;
    const email = `${crypto.randomUUID()}@example.test`;
    const signup = await authPost("sign-up/email", {
      name: "Verified User",
      username,
      email,
      password: "verified-password-123",
      callbackURL: `${provider}/sign-in?verified=1`,
    });
    expect(signup.status).toBe(200);

    const inbox = await fetch(`${mailpit}/api/v1/messages?query=to:${encodeURIComponent(email)}`);
    const message = (await inbox.json()).messages[0];
    const mail = await fetch(`${mailpit}/api/v1/message/${message.ID}`);
    const verificationURL = (await mail.json()).Text.match(/https?:\/\/[^\s<>"]+/)?.[0];
    expect(typeof verificationURL).toBe("string");
    await fetch(verificationURL!, { redirect: "manual" });

    for (const identifier of [username, email]) {
      const signin = await authPost(
        identifier === email ? "sign-in/email" : "sign-in/username",
        identifier === email
          ? { email: identifier, password: "verified-password-123" }
          : { username: identifier, password: "verified-password-123" },
      );
      expect(signin.status).toBe(200);
      expect(signin.headers.get("set-cookie")).toContain("session_token=");
    }
    const absent = await authPost("sign-in/username", {
      username: `missing_${crypto.randomUUID().slice(0, 8)}`,
      password: "wrong-password-123",
    });
    const wrong = await authPost("sign-in/username", {
      username,
      password: "wrong-password-123",
    });
    expect(absent.status).toBe(wrong.status);
    expect(await absent.text()).toBe(await wrong.text());
  });


  test.skipIf(!relyingPartyClientId || !relyingPartyRedirectUri)(
    "restores only a registered relying-party origin after authorization state expires",
    async () => {
      const query = new URLSearchParams({
        client_id: relyingPartyClientId!,
        redirect_uri: relyingPartyRedirectUri!,
      });
      const restored = await fetch(`${provider}/api/auth/relying-party-destination?${query}`);
      expect(restored.status).toBe(200);
      expect(await restored.json()).toEqual({ destination: new URL(relyingPartyRedirectUri!).origin });

      query.set("redirect_uri", "https://attacker.example/callback");
      const rejected = await fetch(`${provider}/api/auth/relying-party-destination?${query}`);
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toEqual({ destination: null });
    },
  );
  test("keeps public OIDC discovery and readiness available", async () => {
    const discovery = await fetch(`${provider}/api/auth/.well-known/openid-configuration`);
    expect(discovery.status).toBe(200);
    expect((await discovery.json()).issuer).toBe(`${provider}/api/auth`);
    expect((await fetch(`${provider}/health/ready`)).status).toBe(200);
  });
  test("serves Elysia and selected Better Auth operations in local OpenAPI docs", async () => {
    const documentation = await fetch(`${provider}/docs/json`);
    expect(documentation.status).toBe(200);
    const spec = await documentation.json() as {
      paths: Record<string, Record<string, {
        summary?: string;
        parameters?: { name: string; in?: string; required?: boolean; example?: string }[];
        requestBody?: {
          content?: Record<string, {
            example?: Record<string, string>;
            schema?: { required?: string[]; properties?: Record<string, unknown> };
          }>;
        };
        responses?: Record<string, { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> }>;
      }>>;
      servers?: { url: string }[];
    };
    for (const path of [
      "/api/auth/config",
      "/api/auth/relying-party-destination",
      "/health/live",
      "/health/ready",
    ]) expect(spec.paths[path]).toBeDefined();
    for (const path of [
      "/api/auth/oauth2/authorize",
      "/api/auth/oauth2/token",
      "/api/auth/.well-known/openid-configuration",
      "/api/auth/sign-in/social",
    ]) expect(spec.paths[path]).toBeUndefined();
    const authOperations = [
      ["/api/auth/sign-up/email", "post"],
      ["/api/auth/sign-in/email", "post"],
      ["/api/auth/send-verification-email", "post"],
      ["/api/auth/verify-email", "get"],
      ["/api/auth/request-password-reset", "post"],
      ["/api/auth/reset-password", "post"],
      ["/api/auth/get-session", "get"],
      ["/api/auth/list-sessions", "get"],
      ["/api/auth/sign-out", "post"],
      ["/api/auth/revoke-session", "post"],
      ["/api/auth/revoke-sessions", "post"],
    ] as const;
    for (const [path, method] of authOperations) expect(spec.paths[path]?.[method]).toBeDefined();

    const signup = spec.paths["/api/auth/sign-up/email"].post?.requestBody?.content?.["application/json"];
    expect(signup?.example).toEqual({
      name: "Placeholder Person",
      email: "person@example.invalid",
      password: "PLACEHOLDER_PASSWORD",
    });
    const resetRequest = spec.paths["/api/auth/reset-password"].post?.requestBody?.content?.["application/json"];
    expect(resetRequest?.schema?.required).toEqual(["newPassword"]);
    expect(spec.paths["/api/auth/reset-password"].post?.parameters).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "token", in: "query", required: false })]),
    );
    for (const path of ["/api/auth/get-session", "/api/auth/list-sessions", "/api/auth/sign-out", "/api/auth/revoke-session", "/api/auth/revoke-sessions"]) {
      expect(spec.paths[path][path.endsWith("sign-out") || path.endsWith("revoke-session") || path.endsWith("revoke-sessions") ? "post" : "get"]?.summary)
        .toContain("Central SSO Session");
    }
    expect(spec.paths["/api/auth/relying-party-destination"].get?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "client_id", required: true }),
        expect.objectContaining({ name: "redirect_uri", required: true }),
      ]),
    );
    const destination = spec.paths["/api/auth/relying-party-destination"].get;
    expect(destination?.responses?.["200"]?.content?.["application/json"]?.schema?.properties?.destination).toBeDefined();
    expect(spec.paths["/api/auth/config"].get?.responses?.["200"]?.content?.["application/json"]?.schema?.properties?.oauthEnabled).toBeDefined();
    expect(spec.paths["/health/live"].get?.responses?.["200"]?.content?.["application/json"]?.schema?.properties?.status).toBeDefined();
    expect(spec.paths["/health/ready"].get?.responses?.["503"]?.content?.["application/json"]?.schema?.properties?.status).toBeDefined();
    const ui = await fetch(`${provider}/docs`);
    expect(ui.status).toBe(200);
    expect(ui.headers.get("content-type")).toContain("text/html");
    expect(spec.servers).toEqual([{ url: "/" }]);
    expect(destination?.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "client_id", required: true, example: "example-client-id" }),
      expect.objectContaining({ name: "redirect_uri", required: true, example: "https://example.test/callback" }),
    ]));
    expect(await (await fetch(`${provider}/api/auth/config`)).json()).toEqual({ oauthEnabled: true, identityDeletionEnabled: true });

    const invalid = await fetch(`${provider}/api/auth/relying-party-destination?client_id=&redirect_uri=https%3A%2F%2Fexample.test%2Fcallback`);
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ type: "validation" });
  });
});
test.skipIf(!process.env.TEST_PRODUCTION_PROVIDER_URL)("does not expose OpenAPI in production-like mode", async () => {
  for (const path of ["/docs", "/docs/json"]) {
    const response = await fetch(`${process.env.TEST_PRODUCTION_PROVIDER_URL}${path}`);
    expect(response.status).toBe(404);
  }
});

test("keeps Central Identity deletion unavailable in production", async () => {
  const server = Bun.spawn([process.execPath, `${import.meta.dir}/index.ts`], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      TEST_PRODUCTION: "false",
      BETTER_AUTH_URL: "https://production-deletion.example.test",
      AUTH_DOMAIN: "production-deletion.example.test",
      BETTER_AUTH_SECRET: "production-deletion-test-secret-not-for-deployment",
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://test:test@127.0.0.1:1/central",
      EMAIL_PROVIDER: "resend",
      EMAIL_FROM: "Central Identity <noreply@example.test>",
      RESEND_API_KEY: "test-unused",
      HOST: "127.0.0.1",
      PORT: "0",
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    let output = "";
    let origin: string | undefined;
    for await (const chunk of server.stdout.pipeThrough(new TextDecoderStream(), { signal: AbortSignal.timeout(5_000) })) {
      output += chunk;
      const port = output.match(/Central Identity listening on 127\.0\.0\.1:(\d+)\n/)?.[1];
      if (port) {
        origin = `http://127.0.0.1:${port}`;
        break;
      }
    }
    if (!origin) throw new Error(`Production test server did not start: ${output}`);
    const config = await fetch(`${origin}/api/auth/config`);
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ identityDeletionEnabled: false });
    for (const [operation, method] of [["methods", "GET"], ["request", "POST"], ["confirm", "POST"]]) {
      const response = await fetch(`${origin}/api/auth/portal/identity-deletion/${operation}`, { method });
      expect(response.status).toBe(404);
    }
  } finally {
    server.kill();
    await server.exited;
  }
}, 10_000);
describe.skipIf(!canTestRetarget)("OAuth client retarget integration", () => {
  test(
    "retargets a disposable OAuth client through the CLI and public callback behavior",
    async () => {
      if (retargetDatabase === process.env.DATABASE_URL) {
        throw new Error("TEST_RETARGET_DATABASE_URL must be separate from DATABASE_URL");
      }
      if (retargetTarget !== "bidding" && retargetTarget !== "reading") {
        throw new Error("TEST_RETARGET_TARGET must be bidding or reading");
      }
      const clientIdVariable = retargetTarget === "bidding"
        ? "BIDDING_OIDC_CLIENT_ID"
        : "READING_OIDC_CLIENT_ID";
      const checkDestination = async (redirectUri: string) => {
        const query = new URLSearchParams({ client_id: retargetClientId!, redirect_uri: redirectUri });
        return fetch(`${retargetProvider}/api/auth/relying-party-destination?${query}`);
      };
      const runRetarget = (signIn: string, recovery: string) => Bun.spawnSync({
        cmd: ["bun", "src/retarget-oauth-client.ts", retargetTarget!],
        cwd: `${import.meta.dir}/..`,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          DATABASE_URL: retargetDatabase!,
          [clientIdVariable]: retargetClientId!,
          OIDC_SIGN_IN_REDIRECT_URI: signIn,
          OIDC_RECOVERY_REDIRECT_URI: recovery,
        },
      });
      const newOrigin = `https://retarget-${crypto.randomUUID()}.example.test`;
      const newSignIn = `${newOrigin}/api/auth/callback/central-identity`;
      const newRecovery = `${newOrigin}/api/identity-recovery/callback`;
      let retargeted = false;

      try {
        const updated = runRetarget(newSignIn, newRecovery);
        expect(updated.exitCode).toBe(0);
        retargeted = true;

        for (const redirectUri of [newSignIn, newRecovery]) {
          const accepted = await checkDestination(redirectUri);
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toEqual({ destination: newOrigin });
        }
        const discovery = await fetch(`${retargetProvider}/api/auth/.well-known/openid-configuration`);
        const { token_endpoint: tokenEndpoint } = await discovery.json() as { token_endpoint: string };
        const authenticatedWithoutCode = await fetch(tokenEndpoint, {
          method: "POST",
          headers: {
            authorization: `Basic ${btoa(`${encodeURIComponent(retargetClientId!)}:${encodeURIComponent(retargetClientSecret!)}`)}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code: "invalid-retarget-test-code",
            redirect_uri: newSignIn,
          }),
        });
        expect(authenticatedWithoutCode.status).toBe(400);
        expect(await authenticatedWithoutCode.json()).toMatchObject({ error: "invalid_grant" });
        for (const redirectUri of [oldSignInRedirect!, oldRecoveryRedirect!]) {
          const rejected = await checkDestination(redirectUri);
          expect(rejected.status).toBe(400);
          expect(await rejected.json()).toEqual({ destination: null });
        }

        const invalid = runRetarget(
          `${newOrigin}/api/auth/callback/central-identity`,
          "https://other.example.test/api/identity-recovery/callback",
        );
        expect(invalid.exitCode).not.toBe(0);
        const unchanged = await checkDestination(newSignIn);
        expect(unchanged.status).toBe(200);
        expect(await unchanged.json()).toEqual({ destination: newOrigin });
      } finally {
        if (retargeted) {
          expect(runRetarget(oldSignInRedirect!, oldRecoveryRedirect!).exitCode).toBe(0);
        }
      }
    },
  );
});
