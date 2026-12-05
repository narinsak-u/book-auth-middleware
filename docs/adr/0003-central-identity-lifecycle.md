# Central Identity disablement and independent sessions

Disabling a Central Identity stops new central sign-ins and ends its Central SSO Sessions, but does not automatically revoke Application Sessions. Each Relying Party remains responsible for revoking its own sessions; emergency termination of existing application access requires explicit action at each Relying Party.

We preserve independent session ownership rather than introduce cross-application logout or event infrastructure. The operational cost is that a compromised existing Application Session may persist until its application revokes or expires it; central disablement alone must never be presented as global logout.

An operator disables a Central Identity through the Central Identity CLI. Disablement revokes only that identity's revocable OAuth access and refresh grants. After disablement, new exchanges of outstanding authorization codes and refresh tokens are rejected. Previously issued access tokens cannot read UserInfo or private profile images. Already-issued signed ID tokens cannot be recalled and expire under their token policy.

Deleting a Central Identity does not cascade to Application Users, Application Sessions, or business records in Relying Parties. Each application applies its own retention and erasure policy; the deletion journey must clearly identify the separate application deletion requests rather than imply ecosystem-wide erasure.

Central deletion erases the Central Profile and credentials, but temporarily retains a minimal tombstone for the deleted subject for at most 90 days. Re-registering with the same email creates a new subject and never restores old links. The tombstone may be personal data and requires a reviewed retention basis.

Central Identity purges the tombstone no later than 90 days after deletion, regardless of whether a Relying Party confirms unlinking. Subject generation must never reuse an old identifier after that purge; Central Identity does not depend on another application's database or deletion workflow to finish its own erasure.

After an authorized central deletion request, Central Identity immediately stops new sign-ins, revokes central grants, and erases the Central Profile and credentials. Only the minimal tombstone remains until its retention deadline; Application Sessions and application-owned data follow their separate policies.

Irreversible Central Identity deletion requires recent reauthentication and explicit confirmation, not merely an active Central SSO Session. Credential and External Provider users both need an appropriate proof path; a person unable to reauthenticate uses Reviewed Recovery before deletion.

The central deletion journey discloses that a minimal tombstone remains for at most 90 days. Deletion cannot ship until its retention basis and automatic purge procedure are reviewed and documented; Relying Party acknowledgment is not a prerequisite.

The Portal offers deletion in development and test environments. Production deletion remains unavailable pending those reviews. The maintenance sweep runs on startup and hourly. The tombstone becomes eligible for purge one hour before the 90-day limit to allow for that interval.
