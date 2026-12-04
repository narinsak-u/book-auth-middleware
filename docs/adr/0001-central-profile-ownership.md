# Central Profile ownership

Central Identity owns the shared user-chosen display name, verified contact email, and optional image. On successful OIDC sign-in, a profile-consuming Relying Party refreshes its local copies from authorized UserInfo claims; application-specific display names, contact preferences, business data, roles, permissions, and sessions remain locally owned. A matching email never establishes an Identity Link or merges Application Users. If a local uniqueness constraint conflicts with a received email, synchronization fails closed rather than claiming or overwriting another user.

We chose a small centrally owned profile instead of a shared application user or shared database: common identity information stays consistent without transferring application ownership or weakening existing-account linking.

External Provider values may seed name and image during enrollment, but later provider sign-ins do not silently change the Central Profile. Subsequent shared-profile changes require an explicit Central Identity action; an email change also requires verification.

Central Identity usernames, including display usernames, remain central sign-in identifiers. They are not shared profile fields or synchronized into application-owned handles.

Relying Parties use a validated ID token for the issuer and subject. Profile-consuming Relying Parties then require UserInfo `sub` to match that subject before applying claims authorized by their OIDC Client's granted scopes. Common profile fields are not duplicated into ID tokens; a verified email is used only when UserInfo reports it as verified.

A profile-consuming Relying Party creates no new Application Session unless it has fetched valid UserInfo, matched its subject to the validated ID token, and committed the authorized profile update. If UserInfo is unavailable, claims disagree, or the local write fails, sign-in fails rather than using stale shared data. This deliberately trades sign-in availability for the guarantee that every successful profile-consuming sign-in has synchronized the authorized Central Profile fields. A subject-only Relying Party verifies identity without receiving or synchronizing profile fields.

Each OIDC Client receives only its approved scopes. Profile-consuming applications request `profile` and/or `email` only for fields they need; a subject-only application requests `openid` alone. Approval of one client never implies access to every Central Profile field.

A Relying Party whose local contract requires an email refuses new and linked sign-ins unless authorized UserInfo supplies a nonempty email with `email_verified: true`. It does not treat an old local email as a synchronized fallback. Subject-only applications have no email requirement.

The shared name is a user-chosen display name; pseudonyms are permitted. It is not verified legal identity, and an External Provider's name may seed it only at enrollment.

Profile changes reach a Relying Party only on that party's next successful OIDC sign-in. Existing Application Sessions may display older profile values; there is no initial polling, push delivery, or per-request UserInfo lookup.

Changing the central contact email requires recent reauthentication, not merely an active Central SSO Session. The new address is verified before it replaces the email disclosed through UserInfo; credential and External Provider identities must both have a usable reauthentication path.

UserInfo exposes an access-controlled Central Identity-hosted `picture` URL or omits the claim. External Provider or arbitrary third-party image URLs are not passed through to Relying Parties, because rendering them would expose user and application activity to the remote image host. Hosted image ingestion needs validation and storage inside the existing deployment.

Initially, Central Identity stores small validated avatar files in its existing PostgreSQL database and serves them from the existing deployment. File type and size are limited; no additional storage service is introduced. Database and backup growth are the trigger to revisit storage.

Avatar ingestion accepts validated uploads or, during enrollment, images fetched only from explicitly approved External Provider image origins. Central Identity never fetches an arbitrary user-supplied image URL.

Approved first-party OIDC Clients retain consentless sign-in. Central Identity discloses each client's approved profile and email access without misrepresenting operator approval as user consent. A user who does not accept an application's required sharing cannot use that application through this arrangement.

Existing Relying Parties preserve legacy application-owned `name`, `email`, and `image` values during migration. They store synchronized Central Profile fields in a distinct projection associated with the Identity Link, rather than overwriting business contact data. Each application explicitly chooses which value it displays or uses for its own purposes; removing a shared projection does not erase application-owned records.

When an OIDC Client loses a profile or email scope, its Relying Party clears the corresponding Central Profile projection at the next successful sign-in. It must not keep using an old shared value as if still authorized; application-owned data remains governed by the application's own policy. An email-dependent application cannot continue signing in after losing required email access until its local contract changes.

The projected Central Profile email is not unique inside a Relying Party and is never used to resolve an Application User. Issuer and subject select the established Identity Link. A linked user may still sign in when their newly verified central email matches another user's application-owned legacy email, without reassigning either account; Just-in-Time Provisioning of unknown subjects continues to check legacy collisions and fail closed.

Business and transactional contact addresses remain application-owned. A Relying Party does not silently replace purchase or other application notifications with the projected Central Profile email; adopting it as an application contact address requires that application's explicit, verified contact-change process.

Central Identity audits Central Profile changes and UserInfo access with the actor or OIDC Client, subject, scopes, and timestamp. It does not log claim values, tokens, or raw request bodies. Audit metadata is access-controlled and subject to a defined retention limit because it still reveals user-to-application activity.

Security audit metadata is automatically deleted after 90 days. A specific record may be held longer only under a documented incident or legal hold; deleted-subject tombstones follow their separate Identity Link retention rule.

A hosted avatar is not publicly retrievable merely by knowing its URL. An authorized Relying Party fetches it server-side under its granted profile access and serves its own copy under the Application Session; the browser receives neither a public Central Identity image URL nor the central access token. Scope removal or central deletion also removes the Relying Party's cached avatar with its Central Profile projection.

Each approved OIDC Client also has an explicit claim allowlist within its granted scopes. Central Identity omits unapproved UserInfo fields, including `picture` for a client approved for `name` alone, while continuing to use the standard UserInfo endpoint. A broad `profile` scope by itself is not permission to disclose every available profile field.

The installed Better Auth OAuth provider returns built-in profile claims for the `profile` scope and does not offer a documented removal hook. Central Identity therefore applies a narrow allowlist at the existing standard UserInfo response boundary, after provider authentication and before disclosure. It fails closed if it cannot establish the authorized client and granted claims; public HTTP checks must prove that unapproved built-in fields never leave the endpoint. This is not a new user-information API or a replacement OIDC implementation.

UserInfo and the private avatar endpoint apply the client's current scope and claim approvals on every request, including requests made with previously issued access tokens. Removed permissions take effect for these disclosures immediately; previously issued ID tokens expire under their existing policy.

When a client is disabled or its grants are reduced so that no further sign-in can clear old data, an operator coordinates removal of the affected Central Profile projections and cached avatars at its Relying Party. Application-owned records remain under the application's own retention policy.

If an External Provider supplies no usable name during enrollment, Central Identity requires the person to choose a display name before continuing OIDC authorization to a Relying Party; it does not publish a placeholder as the shared name.

After a central contact-email change, Central Identity notifies the previous verified address. Control of that old address is not required to complete the change; recent reauthentication and verification of the new address remain required.

If authorized UserInfo contains a `picture` claim but the Relying Party cannot fetch the private image, profile synchronization and sign-in fail. If the claim is absent, the Relying Party clears a previously cached central image and may complete sign-in.

People edit the shared display name and image through Central Identity self-service; central email changes follow the stronger reauthentication and verification flow. Relying Parties cannot write the Central Profile.
