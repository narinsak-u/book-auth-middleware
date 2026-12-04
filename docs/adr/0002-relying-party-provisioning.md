# Relying Party admission and Just-in-Time Provisioning

Each Relying Party decides whether a Central Identity is eligible for a new Application User. An application may provision an eligible, previously unlinked identity at first successful sign-in, but does not grant business roles or permissions merely because central authentication succeeded. An email collision with an unlinked Application User fails closed and requires Reviewed Recovery; matching email never establishes an Identity Link.

We keep admission local rather than treating a Central Identity as an ecosystem-wide application entitlement: applications have independent users, access rules, and migration constraints.

In applications with unlinked legacy users, an unknown central subject defaults to Reviewed Recovery. Even a different email cannot prove that the person is new: unrestricted Just-in-Time Provisioning could create a second Application User with no old data. Such applications enable provisioning only when their own admission rule establishes a genuinely new user. Applications with no legacy users may enable Just-in-Time Provisioning from launch.

While migration remains open, an existing application admits an unknown subject as new only with an application-issued invitation after review of its legacy users. An unmatched or newly verified email is not evidence that no legacy Application User exists. Otherwise the person is directed to Reviewed Recovery.

An application-issued invitation is single-use and bound to the intended validated Central Identity issuer and subject. An email address or possession of an invitation alone cannot select or claim an existing Application User.
