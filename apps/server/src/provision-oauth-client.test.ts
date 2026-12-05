import { describe, expect, test } from "bun:test";
import { parseOAuthClientApproval, validateOAuthRedirectURIs } from "./provision-oauth-client";

const signInCallback = "https://third.example.test/oidc/callback";
const recoveryCallback = "https://third.example.test/recovery/callback";

describe("owned OAuth callback registration", () => {
  test("accepts one exact application callback or one same-origin recovery callback", () => {
    expect(() => validateOAuthRedirectURIs([signInCallback])).not.toThrow();
    expect(() => validateOAuthRedirectURIs([signInCallback, recoveryCallback])).not.toThrow();
  });
  test("accepts exact localhost HTTP callbacks only for local development", () => {
    const callbacks = [
      "http://localhost:5173/api/auth/callback/central-identity",
      "http://localhost:5173/api/identity-recovery/callback",
    ];
    expect(() => validateOAuthRedirectURIs(callbacks)).not.toThrow();
    expect(() => validateOAuthRedirectURIs(callbacks, true)).toThrow();
  });


  test("rejects callbacks that are insecure, duplicate, extra, unsafe, or cross-origin", () => {
    for (const callbacks of [
      ["http://third.example.test/oidc/callback"],
      ["http://127.0.0.1:5173/oidc/callback"],
      ["http://other.localhost:5173/oidc/callback"],
      [signInCallback, signInCallback],
      [signInCallback, recoveryCallback, "https://third.example.test/extra"],
      [signInCallback, "https://other.example.test/recovery/callback"],
      [`${signInCallback}?next=https://other.example.test`],
      [`${signInCallback}#fragment`],
      ["https://user:password@third.example.test/oidc/callback"],
    ]) {
      expect(() => validateOAuthRedirectURIs(callbacks)).toThrow();
    }
  });
});

describe("OIDC client approval", () => {
  test("approves only the requested claims, with subject implicit", () => {
    expect(parseOAuthClientApproval("openid", "")).toEqual({
      scopes: ["openid"],
      approvedUserInfoClaims: [],
    });
    expect(parseOAuthClientApproval("openid profile", "name")).toEqual({
      scopes: ["openid", "profile"],
      approvedUserInfoClaims: ["name"],
    });
  });

  test("rejects unrecognized scopes, internal claims, and claims outside approved scopes", () => {
    expect(() => parseOAuthClientApproval("profile", "name")).toThrow();
    expect(() => parseOAuthClientApproval("openid offline_access", "")).toThrow();
    expect(() => parseOAuthClientApproval("openid profile", "username")).toThrow();
    expect(() => parseOAuthClientApproval("openid profile", "email")).toThrow();
  });
});
