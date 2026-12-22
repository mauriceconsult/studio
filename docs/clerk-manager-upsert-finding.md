# Finding: Clerk webhook Manager upsert restores revoked access

The existing Clerk webhook calls Manager's email-keyed `users/upsert` for
`user.created` and `user.updated`. That operation restores revoked access.
A webhook delivery or retry can therefore restore access that an operator
previously revoked.

The chat rebuild does not add or extend this call. Signature checks, ordering
and tombstones limit which events Studio accepts, but cannot undo a Manager
side effect that succeeded before a Studio transaction failed. Manager and
Studio cannot commit atomically; retries can repeat the existing upsert.
Review the Manager revocation and webhook provisioning design separately
before enabling the rebuilt chat.
