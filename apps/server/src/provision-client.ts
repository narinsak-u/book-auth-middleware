import { parseOAuthClientApproval, provisionOAuthClient, updateOAuthClientApproval } from "./provision-oauth-client";

const args = process.argv.slice(2);
const [clientName, emailPrefix, signInCallback, recoveryCallback, ...extra] = args;
if (clientName === "--update-approval") {
  const [, clientId, scopes, claims] = args;
  if (!clientId || !scopes || claims === undefined || extra.length) {
    throw new Error("Usage: bun run provision:client --update-approval <client-id> '<scopes>' '<optional UserInfo claims>'");
  }
  await updateOAuthClientApproval(clientId, parseOAuthClientApproval(scopes, claims));
} else {
  if (!clientName || !emailPrefix || !signInCallback || extra.length) {
    throw new Error("Usage: bun run provision:client <client-name> <email-prefix> <sign-in-callback> [recovery-callback] (set OIDC_CLIENT_SCOPES and OIDC_CLIENT_USERINFO_CLAIMS as space-separated lists; default: openid only)");
  }
  await provisionOAuthClient(
    clientName,
    emailPrefix,
    recoveryCallback ? [signInCallback, recoveryCallback] : [signInCallback],
    parseOAuthClientApproval(
      process.env.OIDC_CLIENT_SCOPES ?? "openid",
      process.env.OIDC_CLIENT_USERINFO_CLAIMS ?? "",
    ),
  );
}
