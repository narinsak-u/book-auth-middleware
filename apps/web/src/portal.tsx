import { authorizationResume, resumeSignInPath, verificationCallback } from "./authorization-resume";
import { authClient } from "./auth-client";
import { confirmedLinkedProvider } from "./provider-link";
import { SuccessToast } from "./success-toast";
import { useEffect, useState, type FormEvent } from "react";

type Session = { user: { email: string; name: string } } | null;

function Brand() {
  return <a className="brand" href="/" aria-label="Central Identity home"><span className="brand-mark" aria-hidden="true">C</span><span>Central Identity</span></a>;
}

function DisplayName({ name, onSave, disabled }: { name: string; onSave: (name: string) => void; disabled: boolean }) {
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<"blank" | "failed" | "saved">();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = draft.trim();
    if (!nextName) {
      setStatus("blank");
      return;
    }
    setSaving(true);
    setStatus(undefined);
    try {
      const { error } = await authClient.updateUser({ name: nextName });
      if (error) throw error;
      setDraft(nextName);
      onSave(nextName);
      setStatus("saved");
    } catch {
      setStatus("failed");
    } finally {
      setSaving(false);
    }
  }

  return <form className="profile-form" onSubmit={save} aria-busy={saving}>
    <label htmlFor="display-name">Display name</label>
    <p id="display-name-help" className="field-hint">Choose the name you share with connected applications. It may be a pseudonym. Central Identity does not verify it as your legal name.</p>
    <input id="display-name" name="name" autoComplete="nickname" value={draft}
      aria-describedby={status === "blank" ? "display-name-help display-name-error" : "display-name-help"}
      aria-invalid={status === "blank"} disabled={disabled || saving}
      onChange={(event) => { setDraft(event.target.value); setStatus(undefined); }} />
    <button className="button" type="submit" disabled={disabled || saving}>{saving ? "Saving…" : "Save display name"}</button>
    {status === "blank" && <p id="display-name-error" className="form-error" role="alert">Choose a display name.</p>}
    {status === "failed" && <p className="form-error" role="alert">Your display name could not be saved. Try again.</p>}
    {status === "saved" && <p className="form-status" role="status">Display name saved. Connected applications can receive it at your next sign-in. Existing Application Sessions do not update automatically.</p>}
  </form>;
}
type ApprovedClientClaims = {
  name: boolean;
  givenName: boolean;
  familyName: boolean;
  picture: boolean;
  email: boolean;
  emailVerified: boolean;
};

type ApprovedClient = { name: string; claims: ApprovedClientClaims };

function isApprovedClient(value: unknown): value is ApprovedClient {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!("name" in value) || typeof value.name !== "string" || !("claims" in value)) return false;
  const claims = value.claims;
  if (typeof claims !== "object" || claims === null || Array.isArray(claims)) return false;
  return ["name", "givenName", "familyName", "picture", "email", "emailVerified"]
    .every((claim) => claim in claims && typeof Reflect.get(claims, claim) === "boolean");
}

function isApprovedClientsPayload(value: unknown): value is { clients: ApprovedClient[] } {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !("clients" in value)) return false;
  return Array.isArray(value.clients) && value.clients.every(isApprovedClient);
}

function ApprovedClientAccess() {
  const [clients, setClients] = useState<ApprovedClient[]>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/portal/approved-clients", { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const payload: unknown = await response.json();
        if (!isApprovedClientsPayload(payload)) throw new Error();
        if (active) setClients(payload.clients);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const claimLabels: [keyof ApprovedClientClaims, string][] = [
    ["name", "display name"],
    ["givenName", "given name"],
    ["familyName", "family name"],
    ["picture", "profile picture"],
    ["email", "email address"],
    ["emailVerified", "email verification status"],
  ];

  return <section className="client-access" aria-labelledby="client-access-title" aria-busy={clients === undefined && !failed}>
    <h2 id="client-access-title">Approved first-party application access</h2>
    <p>Central Identity operators approve these capabilities. This is not user consent and does not provide an opt-out.</p>
    {failed && <p role="alert">Approved access could not be loaded. Reload this page to check current settings.</p>}
    {!failed && clients === undefined && <p role="status">Loading approved access…</p>}
    {!failed && clients?.length === 0 && <p>No connected applications are currently approved to receive profile fields.</p>}
    {!failed && clients && clients.length > 0 && <ul>
      {clients.map((client, index) => {
        const fields = claimLabels.filter(([claim]) => client.claims[claim]).map(([, label]) => label);
        return <li key={`${client.name}-${index}`}>
          <strong>{client.name}</strong>
          <span>{fields.length ? `May receive ${fields.join(", ")}.` : "Identity only; no profile fields are approved."}</span>
        </li>;
      })}
    </ul>}
  </section>;
}

const emailChangePath = "/api/auth/portal/email-change";
const proofMethodLabels = { credential: "Password", google: "Google", github: "GitHub" };
type ProofMethod = keyof typeof proofMethodLabels;
const emailChangeMessages = {
  pending: "Check your new inbox. Your current email stays in use until you verify the new address.",
  verified: "Your new email is verified.",
  occupied: "Choose a different email address.",
  invalid: "This link expired, was already used, or was opened in a different session. Request a new link from the Portal.",
  failed: "Identity confirmation failed. Use your current password or the account already linked to Central Identity.",
  unavailable: "Email change is not available for this session.",
  requestFailed: "Verification email could not be requested. Check the new address and try again.",
};

function ProfileEmail({ disabled, onChange }: { disabled: boolean; onChange: (email: string) => void }) {
  const [token, setToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("verifyEmail"));
  const [methods, setMethods] = useState<ProofMethod[]>();
  const [method, setMethod] = useState<ProofMethod>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<keyof typeof emailChangeMessages | undefined>(() => {
    const result = new URLSearchParams(window.location.search).get("emailChange");
    if (result === "pending" || result === "failed") return result;
  });
  useEffect(() => {
    function readLink() {
      setToken(new URLSearchParams(window.location.hash.slice(1)).get("verifyEmail"));
      setStatus(undefined);
    }
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, []);

  async function open() {
    setBusy(true);
    setStatus(undefined);
    try {
      const response = await fetch(`${emailChangePath}/methods`);
      if (!response.ok) throw new Error();
      const { methods }: { methods: ProofMethod[] } = await response.json();
      setMethods(methods);
      setMethod(methods[0]);
    } catch {
      setStatus("unavailable");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setStatus(undefined);
    try {
      const response = await fetch(`${emailChangePath}/${token ? "verify" : "request"}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(token ? { token } : { method, email: fields.get("email"), password: fields.get("password") ?? undefined }),
      });
      if (!response.ok) {
        setStatus(response.status === 409 ? "occupied" : token ? "invalid" : response.status === 403 ? "failed" : "requestFailed");
        return;
      }
      const data = await response.json();
      if (token) {
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
        setToken(null);
        onChange(data.email);
        setStatus("verified");
      } else if (data.status === "reauthenticate") {
        window.location.assign(data.url);
      } else {
        setMethods(undefined);
        setStatus("pending");
      }
    } catch {
      setStatus(token ? "invalid" : "requestFailed");
    } finally {
      setBusy(false);
    }
  }

  const error = status !== "pending" && status !== "verified";
  return <form className="profile-form" aria-label="Change Central Profile email" onSubmit={submit} aria-busy={busy}>
    {token ? <>
      <p className="field-hint">Confirm that you want to make the new address your Central Identity email.</p>
      <button className="button" disabled={busy || disabled}>Confirm new email</button>
      <a href="/">Return to Portal</a>
    </> : method && methods ? <>
      <p className="field-hint">Confirm your identity. Open the verification link in this browser to finish the change.</p>
      <label htmlFor="new-email">New email address</label>
      <input id="new-email" name="email" type="email" autoComplete="email" required disabled={busy || disabled} />
      <label htmlFor="email-proof">Confirm with</label>
      <select id="email-proof" value={method} onChange={(event) => setMethod(methods.find((available) => available === event.target.value))} disabled={busy || disabled}>
        {methods.map((available) => <option key={available} value={available}>{proofMethodLabels[available]}</option>)}
      </select>
      {method === "credential" && <>
        <label htmlFor="email-change-password">Current password</label>
        <input id="email-change-password" name="password" type="password" autoComplete="current-password" required disabled={busy || disabled} />
      </>}
      <button className="button" disabled={busy || disabled}>{method === "credential" ? "Send verification email" : `Confirm with ${proofMethodLabels[method]}`}</button>
      <button className="button button-secondary" type="button" onClick={() => setMethods(undefined)} disabled={busy || disabled}>Cancel</button>
    </> : methods ? <p className="field-hint">No sign-in method is available to confirm an email change.</p> :
      <button className="button button-secondary" type="button" onClick={open} disabled={busy || disabled}>Change email address</button>}
    {status && <p role={error ? "alert" : "status"} className={error ? "form-error" : "form-status"}>{emailChangeMessages[status]}</p>}
  </form>;
}

const avatarPath = "/api/auth/portal/avatar";
const avatarMessages = {
  uploaded: "Profile photo saved.",
  removed: "Profile photo removed.",
  invalid: "Choose a valid JPEG, PNG, or WebP image up to 2 MB.",
  failed: "Your profile photo could not be changed. Try again.",
  unavailable: "Your profile photo status could not be loaded. Reload to try again.",
};

function ProfileAvatar({ disabled }: { disabled: boolean }) {
  const [hasAvatar, setHasAvatar] = useState<boolean | null>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<keyof typeof avatarMessages>();
  useEffect(() => {
    const controller = new AbortController();
    fetch(avatarPath, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error();
      const data: { hasAvatar: boolean } = await response.json();
      setHasAvatar(data.hasAvatar);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setHasAvatar(null);
        setStatus("unavailable");
      }
    });
    return () => controller.abort();
  }, []);

  async function changePhoto(method: "POST" | "DELETE", body?: FormData) {
    setBusy(true);
    setStatus(undefined);
    try {
      const response = await fetch(avatarPath, { method, body });
      if (!response.ok) {
        setStatus([400, 413, 415].includes(response.status) ? "invalid" : "failed");
        return false;
      }
      setHasAvatar(method === "POST");
      setStatus(method === "POST" ? "uploaded" : "removed");
      return true;
    } catch {
      setStatus("failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new FormData(form);
    const file = body.get("avatar");
    if (file instanceof File && file.size > 2 * 1024 * 1024) {
      setStatus("invalid");
      return;
    }
    if (await changePhoto("POST", body)) form.reset();
  }

  const blocked = disabled || busy || hasAvatar === undefined;
  const success = status === "uploaded" || status === "removed";
  return <form className="profile-form" aria-label="Profile photo" onSubmit={upload} aria-busy={busy}>
    <label htmlFor="profile-avatar">Profile photo (optional)</label>
    <p id="profile-avatar-hint" className="field-hint">JPEG, PNG, or WebP up to 2 MB. Only approved connected applications can retrieve your photo.</p>
    <input id="profile-avatar" name="avatar" type="file" accept="image/jpeg,image/png,image/webp" aria-describedby="profile-avatar-hint" required disabled={blocked} />
    <button className="button" disabled={blocked}>Upload photo</button>
    {hasAvatar && <button className="button button-secondary" type="button" onClick={() => changePhoto("DELETE")} disabled={blocked}>Remove photo</button>}
    {status && <p role={success ? "status" : "alert"} className={success ? "form-status" : "form-error"}>{avatarMessages[status]}</p>}
  </form>;
}

const identityDeletionPath = "/api/auth/portal/identity-deletion";
const deletionPhrase = "DELETE CENTRAL IDENTITY";
type DeletionStep =
  | { stage: "closed" }
  | { stage: "proof"; methods: ProofMethod[]; method: ProofMethod | undefined }
  | { stage: "confirm"; token: string };

function IdentityDeletion({ enabled, disabled }: { enabled: boolean | undefined; disabled: boolean }) {
  const [step, setStep] = useState<DeletionStep>(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("confirmDeletion");
    return token ? { stage: "confirm", token } : { stage: "closed" };
  });
  const [error, setError] = useState(() => new URLSearchParams(window.location.search).has("identityDeletion")
    ? "Provider proof failed. Use the account already linked to your Central Identity, or use Reviewed Recovery if you lost access."
    : "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    if (!hash.has("confirmDeletion") && !url.searchParams.has("identityDeletion")) return;
    hash.delete("confirmDeletion");
    url.hash = hash.toString();
    url.searchParams.delete("identityDeletion");
    window.history.replaceState(window.history.state, "", url);
  }, []);

  async function open() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${identityDeletionPath}/methods`);
      if (!response.ok) throw new Error();
      const { methods }: { methods: ProofMethod[] } = await response.json();
      setStep({ stage: "proof", methods, method: methods[0] });
    } catch {
      setError("Could not load reauthentication methods. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step.stage === "closed") return;
    const fields = new FormData(event.currentTarget);
    const confirming = step.stage === "confirm";
    if (confirming && fields.get("confirmation") !== deletionPhrase) return;
    if (step.stage === "proof" && !step.method) return;
    const body = step.stage === "confirm"
      ? { token: step.token, confirmation: fields.get("confirmation") }
      : { method: step.method, password: fields.get("password") ?? undefined };
    event.currentTarget.reset();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${identityDeletionPath}/${confirming ? "confirm" : "request"}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        if (confirming && (response.status === 400 || response.status === 401)) {
          setStep({ stage: "closed" });
          setError("Your proof is no longer valid in this Central SSO Session. Reauthenticate to start again.");
        } else {
          setError(response.status === 403 && !confirming
            ? "Reauthentication failed. Use your current password or the linked provider. If you lost access, use Reviewed Recovery."
            : "Could not complete the request. Try again.");
        }
        return;
      }
      if (confirming) {
        window.location.replace("/sign-in?identityDeleted=1");
        return;
      }
      const data: { status: "confirm"; token: string } | { status: "reauthenticate"; url: string } = await response.json();
      if (data.status === "reauthenticate") window.location.assign(data.url);
      else setStep({ stage: "confirm", token: data.token });
    } catch {
      setError("Could not complete the request. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (enabled === undefined) return null;
  return <section aria-labelledby="identity-deletion-title">
    <h2 id="identity-deletion-title">Delete Central Identity</h2>
    {enabled ? <>
      <p>Deletion is permanent. It erases your Central Profile and credentials and ends your Central SSO Sessions.</p>
      <p>Central Identity keeps only your former subject identifier and deletion and expiry times for up to 90 days.</p>
      <p>Your Application Users, data, and Application Sessions stay with each application. Contact each application separately to request deletion or sign out there.</p>
      {step.stage === "closed" ? <button className="button button-secondary" type="button" onClick={open} disabled={busy || disabled}>Start Central Identity deletion</button> :
        <form className="profile-form" aria-label="Central Identity deletion" onSubmit={submit} aria-busy={busy}>
          {step.stage === "confirm" ? <>
            <label htmlFor="identity-deletion-confirmation">Type {deletionPhrase} to confirm</label>
            <input id="identity-deletion-confirmation" name="confirmation" pattern={deletionPhrase} autoComplete="off" required disabled={busy || disabled} />
            <button className="button" disabled={busy || disabled}>Permanently delete Central Identity</button>
          </> : step.method ? <>
            <label htmlFor="identity-deletion-method">Reauthenticate with</label>
            <select id="identity-deletion-method" value={step.method} onChange={(event) => {
              setStep({ ...step, method: step.methods.find((method) => method === event.target.value) });
            }} disabled={busy || disabled}>
              {step.methods.map((method) => <option key={method} value={method}>{proofMethodLabels[method]}</option>)}
            </select>
            {step.method === "credential" && <>
              <label htmlFor="identity-deletion-password">Current password</label>
              <input id="identity-deletion-password" name="password" type="password" autoComplete="current-password" required disabled={busy || disabled} />
            </>}
            <button className="button" disabled={busy || disabled}>Reauthenticate</button>
            <p className="field-hint">If you no longer control a sign-in method, contact your Central Identity administrator for Reviewed Recovery.</p>
          </> : <p>No sign-in method can confirm deletion. Contact your Central Identity administrator for Reviewed Recovery.</p>}
          <button className="button button-secondary" type="button" onClick={() => {
            setStep({ stage: "closed" });
            setError("");
          }} disabled={busy || disabled}>Cancel deletion</button>
        </form>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </> : <p>Central Identity deletion is unavailable in production pending review of how long the deleted subject is kept and how it is purged.</p>}
  </section>;
}

function SignOut({ email, name, onSaveName, onSaveEmail, canContinue, allowLinking, linkedProvider, identityDeletionEnabled }: {
  identityDeletionEnabled: boolean | undefined;
  email: string;
  name: string;
  onSaveName: (name: string) => void;
  onSaveEmail: (email: string) => void;
  canContinue: boolean;
  allowLinking: boolean;
  linkedProvider: "google" | "github" | undefined;
}) {
  const [pending, setPending] = useState(false);
  const [ended, setEnded] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState("");
  useEffect(() => {
    if (linkedProvider) setSuccess(`${linkedProvider === "google" ? "Google" : "GitHub"} account linked successfully.`);
  }, [linkedProvider]);
  const [messageError, setMessageError] = useState(false);
  async function continueSignIn() {
    setPending(true);
    setMessageError(false);
    setMessage("Continuing sign-in…");
    try {
      const { error } = await authClient.oauth2.continue({ postLogin: true });
      if (error) throw error;
    } catch {
      setMessage("Your application request could not be resumed. Return to the application and start sign-in again.");
      setMessageError(true);
      setPending(false);
    }
  }
  async function link(provider: "google" | "github") {
    setPending(true);
    setMessageError(false);
    setMessage(`Opening ${provider === "google" ? "Google" : "GitHub"} to link your account…`);
    try {
      const { error } = await authClient.linkSocial({ provider, callbackURL: `/?providerLinked=${provider}` });
      if (error) throw error;
    } catch {
      setMessage("Provider link failed. Sign in to the provider account you want to add.");
      setMessageError(true);
      setPending(false);
    }
  }
  async function signOut() {
    setPending(true);
    setMessageError(false);
    setMessage("Signing out of Central Identity…");
    try {
      const { error } = await authClient.signOut();
      if (error) throw error;
      setEnded(true);
      setPending(false);
      setMessage("");
      setSuccess("Central SSO Session ended.");
    } catch {
      setPending(false);
      setMessage("Central sign-out could not be completed. Try again.");
      setMessageError(true);
    }
  }
  return <section className="session-panel" aria-labelledby="session-title" aria-busy={pending}>
    <span className="session-symbol" aria-hidden="true">{ended ? "✓" : "●"}</span>
    <h1 id="session-title">{ended ? "Central SSO Session ended" : name.trim() ? "Your Central Identity is ready." : "Choose your display name."}</h1>
    {!ended && <p className="signed-in-as">Signed in as <strong>{email}</strong></p>}
    {!ended && <p>Use this Central SSO Session to continue to a connected application. Each application keeps its own Application Session.</p>}
    {!ended && <DisplayName name={name} onSave={onSaveName} disabled={pending} />}
    {!ended && <ProfileEmail disabled={pending} onChange={onSaveEmail} />}
    {!ended && <ProfileAvatar disabled={pending} />}
    {!ended && <ApprovedClientAccess />}
    {!ended && canContinue && <button className="button button-secondary" type="button" onClick={continueSignIn} disabled={pending || !name.trim()}>Continue to application</button>}
    {allowLinking && !ended && <div className="account-links"><p>Add another provider explicitly; email matching does not link accounts.</p><button className="button" type="button" onClick={() => link("google")} disabled={pending}>{pending ? "Please wait…" : "Link Google"}</button><button className="button button-secondary" type="button" onClick={() => link("github")} disabled={pending}>{pending ? "Please wait…" : "Link GitHub"}</button></div>}
    <div className="signout-note"><strong>Signing out here is central only.</strong><br />Existing Book Bidding and Read in Peace Application Sessions remain active until you sign out in each application or they expire.</div>
    {!ended && <button className="button button-secondary" type="button" onClick={signOut} disabled={pending}>{pending ? "Signing out…" : "Sign out of Central Identity"}</button>}
    {!ended && <IdentityDeletion enabled={identityDeletionEnabled} disabled={pending} />}
    {message && <p role={messageError ? "alert" : "status"} aria-live={messageError ? "assertive" : "polite"} className={messageError ? "form-error" : "form-status"}>{message}</p>}
    {success && <SuccessToast message={success} />}
  </section>;
}

export function Portal({ mode }: { mode: "home" | "sign-in" }) {
  const [session, setSession] = useState<Session | undefined>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [config, setConfig] = useState<{ oauthEnabled: boolean; identityDeletionEnabled: boolean }>();
  const oauthEnabled = config?.oauthEnabled;
  const [linkedProvider, setLinkedProvider] = useState<"google" | "github">();

  useEffect(() => {
    authClient.getSession()
      .then(({ data }) => setSession(data?.user ? { user: { email: data.user.email, name: data.user.name } } : null))
      .catch(() => setSession(null));
  }, []);
  useEffect(() => {
    fetch("/api/auth/config").then((response) => response.json()).then(setConfig);
  }, []);

  const params = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
  const providerHint = params?.get("providerLinked") ?? null;
  const sessionEmail = session?.user.email;
  useEffect(() => {
    if (!providerHint || !sessionEmail || oauthEnabled !== true) {
      setLinkedProvider(undefined);
      return;
    }
    let active = true;
    void authClient.listAccounts()
      .then(({ data, error }) => {
        if (active && !error) setLinkedProvider(confirmedLinkedProvider(providerHint, data));
      })
      .catch(() => {
        if (active) setLinkedProvider(undefined);
      });
    return () => {
      active = false;
    };
  }, [providerHint, sessionEmail, oauthEnabled]);
  const isSignedAuthorizeRequest = params !== null && params.has("sig") && params.has("client_id");
  const oauthQuery = params?.get("oauth_query") ?? (isSignedAuthorizeRequest ? window.location.search.slice(1) : null);
  const hasAuthorizationRequest = oauthQuery !== null;
  const resume = authorizationResume(params?.get("resume_redirect_uri")
    ? `client_id=${encodeURIComponent(params.get("resume_client_id") ?? "")}&redirect_uri=${encodeURIComponent(params.get("resume_redirect_uri")!)}`
    : oauthQuery);
  const recoveryReturnTo = resumeSignInPath(resume);

  const verificationError = params?.get("error") === "EMAIL_NOT_VERIFIED" || params?.get("error_description")?.toLowerCase().includes("email not verified");
  const identityDeleted = params?.get("identityDeleted") === "1";

  useEffect(() => {
    if (verificationError) setError("Verify your email address before signing in.");
    else if (params?.has("error")) setError("Sign-in was refused. Use the provider already linked to your identity; matching email never links accounts.");
    else if (identityDeleted) setNotice("Central Identity deleted. Your Application Users, data, and Application Sessions remain separate.");
    else if (params?.has("verified")) setNotice("Email verified. You can now sign in.");
  }, [verificationError, identityDeleted]);
  useEffect(() => {
    if (mode === "home" && session === null) window.location.replace("/sign-in");
  }, [mode, session]);
  useEffect(() => {
    if (mode === "sign-in" && session?.user.name.trim() && !hasAuthorizationRequest && resume) {
      const query = new URLSearchParams({ client_id: resume.clientId, redirect_uri: resume.redirectUri });
      void fetch(`/api/auth/relying-party-destination?${query}`)
        .then(async (response) => {
          const result: { destination?: unknown } = await response.json();
          if (!response.ok || typeof result.destination !== "string") throw new Error("Relying Party request is no longer available.");
          window.location.replace(result.destination);
        })
        .catch(() => setError("Your original application request expired. Return to that application and start sign-in again."));
    }
  }, [mode, session, hasAuthorizationRequest, resume?.clientId, resume?.redirectUri]);

  if (session?.user) return <main className="portal-shell"><header className="topbar"><Brand /><span className="secure-label"><span aria-hidden="true"></span> Central SSO Session active</span></header><SignOut
    email={session.user.email} name={session.user.name} allowLinking={oauthEnabled === true} linkedProvider={linkedProvider}
    canContinue={mode === "home" && isSignedAuthorizeRequest}
    identityDeletionEnabled={config?.identityDeletionEnabled}
    onSaveName={(name) => setSession((current) => current ? { user: { ...current.user, name } } : current)}
    onSaveEmail={(email) => setSession((current) => current ? { user: { ...current.user, email } } : current)} /></main>;
  if (mode === "home") return <main className="portal-shell"><header className="topbar"><Brand /></header><section className="loading-panel" role="status">{session === null ? "Opening sign-in…" : "Checking your Central SSO Session…"}</section></main>;

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    const identifier = String(fields.get("identifier"));
    const callbackURL = hasAuthorizationRequest && oauthQuery
      ? `/api/auth/oauth2/authorize?${oauthQuery}`
      : resume ? resumeSignInPath(resume) : "/";
    try {
      const result = identifier.includes("@")
        ? await authClient.signIn.email({
          email: identifier,
          password: String(fields.get("password")),
          callbackURL,
        })
        : await authClient.signIn.username({
          username: identifier,
          password: String(fields.get("password")),
          callbackURL,
        });
      if (result.error) throw result.error;
      if (!result.data?.redirect) window.location.assign(result.data?.url ?? callbackURL);
    } catch {
      setError("That username or email and password did not match. Check them and try again.");
      setPending(false);
    }
  }
  async function signIn(provider: "google" | "github") {
    setPending(true);
    setError("");
    try {
      const { error } = await authClient.signIn.social({
        provider,
        callbackURL: hasAuthorizationRequest && oauthQuery
          ? `/api/auth/oauth2/authorize?${oauthQuery}`
          : resume ? resumeSignInPath(resume) : "/",
      });
      if (error) throw error;
    } catch {
      setError("Sign-in failed. Use a provider account with verified email. If that email already has an identity, sign in with its linked provider; matching email never links accounts.");
      setPending(false);
    }
  }

  return <main className="portal-shell">
    {session === undefined && <section className="loading-panel" role="status">Checking your Central SSO Session…</section>}
    <div className="signin-layout">
      <section className="welcome-panel" aria-labelledby="welcome-title">
        <p className="welcome-kicker">Your sign-in, in one place</p>
        <h1 id="welcome-title">One Central Identity.<br />Your applications stay yours.</h1>
        <p>Sign in to continue. Book Bidding and Read in Peace each keep their own Application Session and access rules.</p>
        <div className="privacy-mark" aria-hidden="true"><span></span><span></span><span></span></div>
      </section>
      <section className="form-panel" aria-labelledby="signin-title" hidden={session === undefined || oauthEnabled === undefined}>
        <p className="form-kicker">Welcome</p>
        <h2 id="signin-title">Sign in to Central Identity</h2>
        <p className="form-intro">Use your username or email and password. A verified email is required for new identities.</p>
        <form onSubmit={submitPassword} aria-busy={pending}>
          <label htmlFor="identifier">Username or email</label>
          <input id="identifier" name="identifier" autoComplete="username" required disabled={pending} />
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required disabled={pending} />
          <button className="button" type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
        </form>
        {oauthEnabled && <>
          <p className="form-intro">Or continue with a linked provider. Matching email never links accounts.</p>
          <button className="button button-secondary" type="button" onClick={() => signIn("google")} disabled={pending}>Continue with Google</button>
          <button className="button button-secondary" type="button" onClick={() => signIn("github")} disabled={pending}>Continue with GitHub</button>
          <p className="form-intro">GitHub users with private email must grant access to a verified email.</p>
        </>}
        {typeof window !== "undefined" && new URLSearchParams(window.location.hash.slice(1)).has("verifyEmail") &&
          <p className="form-error" role="alert">Open your email verification link in the browser where you requested the change.</p>}
        {notice && <p className="form-status" role="status">{notice}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="account-links">
          <a href={`/sign-up${oauthQuery ? `?oauth_query=${encodeURIComponent(oauthQuery)}` : ""}`}>Create a Central Identity</a>
          <p><a href={`/forgot-password?returnTo=${encodeURIComponent(recoveryReturnTo)}`}>Forgot your password?</a></p>
        </div>
        {mode === "sign-in" && <p className="direct-note">A Relying Party resumes only when Better Auth provides a valid authorization request.</p>}
      </section>
    </div>
  </main>;
}

export function Enrollment() {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [showToast, setShowToast] = useState(false);
  const params = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
  const oauthQuery = params?.get("oauth_query") ?? null;
  const invitation = params?.get("invitation") ?? "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    const callback = new URL(verificationCallback(window.location.origin, authorizationResume(oauthQuery)));
    try {
      const response = await fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(invitation ? { "x-enrollment-invitation": invitation } : {}),
        },
        body: JSON.stringify({
          name: String(fields.get("name")),
          username: String(fields.get("username")),
          email: String(fields.get("email")),
          password: String(fields.get("password")),
          callbackURL: callback.toString(),
        }),
      });
      if (!response.ok) throw new Error("Enrollment failed");
      setSubmitted(true);
      setShowToast(true);
    } catch {
      setError("Registration failed. Check your details or try a different username or email.");
    } finally {
      setPending(false);
    }
  }

  return <main className="portal-shell">
    <div className="signin-layout">
      <section className="welcome-panel" aria-labelledby="signup-welcome-title">
        <p className="welcome-kicker">A single identity</p>
        <h1 id="signup-welcome-title">Your applications stay yours.</h1>
        <p>Create your Central Identity to continue to connected applications. Verify your email to finish setting up your account.</p>
        <div className="privacy-mark" aria-hidden="true"><span></span><span></span><span></span></div>
      </section>
      <section className="form-panel" aria-labelledby="signup-title">
        <p className="form-kicker">Get started</p>
        <h2 id="signup-title">Create a Central Identity</h2>
        <p className="form-intro">Use one identity to sign in to connected applications.</p>
        {submitted ? <p role="status">If this email can be enrolled, check your inbox for next steps.</p> : <form onSubmit={submit} aria-busy={pending}>
          <label htmlFor="signup-name">Name</label><input id="signup-name" name="name" autoComplete="name" required disabled={pending} />
          <label htmlFor="signup-username">Username</label><input id="signup-username" name="username" autoComplete="username" autoCapitalize="none" minLength={3} maxLength={30} pattern="[A-Za-z0-9_]+" aria-describedby="signup-username-help" required disabled={pending} />
          <p className="field-hint" id="signup-username-help">Use 3–30 letters, numbers, or underscores.</p>
          <label htmlFor="signup-email">Email address</label><input id="signup-email" name="email" type="email" autoComplete="email" required disabled={pending} />
          <label htmlFor="signup-password">Password</label><input id="signup-password" name="password" type="password" autoComplete="new-password" minLength={8} aria-describedby="signup-password-help" required disabled={pending} />
          <p className="field-hint" id="signup-password-help">Use at least 8 characters.</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          {pending && <p className="form-status" role="status" aria-live="polite">Submitting your request…</p>}
          <button className="button" type="submit" disabled={pending}>{pending ? "Please wait…" : "Continue"}</button>
        </form>}
        {showToast && <SuccessToast message="If this email can be enrolled, check your inbox for next steps." />}
        <div className="account-links"><a href="/sign-in">Return to sign in</a></div>
      </section>
    </div>
  </main>;
}
