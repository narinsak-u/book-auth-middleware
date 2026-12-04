# Identity Links bind issuer and subject

A Relying Party selects an Application User only through an Identity Link keyed by the validated OIDC issuer and subject. An issuer change never reuses existing links merely because subjects match; preserve the issuer across deployments where possible and otherwise migrate links through explicit review. This also applies to Just-in-Time Provisioning invitations, which are bound to the same pair.

We reject subject-only linkage because a subject is meaningful only within its issuer. Read in Peace currently stores a fixed `providerId` and subject without the issuer, so its existing links need an explicit migration rather than a silent configuration retarget.

Migration of subject-only legacy links backfills an issuer only from verified historical deployment records for that link. Ambiguous rows are quarantined for Reviewed Recovery; the current configured issuer and matching email are not sufficient evidence.
