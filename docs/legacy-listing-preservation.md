# Legacy listing preservation

The legacy listing audit is permanently read-only. It uses the MongoDB driver exposed by Mongoose and reads the existing `listings` and `users` collections directly. It does not register Mongoose models, create collections or indexes, or change any listing, user, review, password, ownership, or approval status.

## Read-only audit

From the project root, run:

```sh
npm run legacy:audit
```

The command accepts no flags. It reports listing counts by approval status, missing status, required-field issues, invalid or missing owner references, incompatible approved records, and records that may be suitable for manual review. Repeated runs leave documents and database structure unchanged.

Use a non-production database and, where available, a MongoDB account with read-only permissions. The program does not print the connection string.

Incomplete Wanderlust records remain in place and are hidden from public property results. The audit does not convert records or change any approval status. A future conversion process will be separate and explicitly reviewed.

## Legacy record protection

Owners and administrators cannot delete records that fail the NIVASA property compatibility check. The admin properties page labels those records as protected. A pending listing with all required NIVASA fields remains deletable under the existing owner or administrator authorization rules.

## Cloudinary cleanup recovery

When an asset cannot be deleted, NIVASA records its public ID in the `cloudinarycleanups` collection with its creation time, retry count and last failure. The retry process checks listing references again before calling Cloudinary. Shared assets remain queued, and successful or already-missing assets are removed from the cleanup ledger.

Run a manual retry from the project root:

```sh
npm run cloudinary:retry
```

If a cleanup record cannot be written, the server log prints the affected public ID with a sanitized recovery message. It never prints Cloudinary credentials.

## Development data

No NIVASA seed utility is provided. The application has empty states and lets users create properties through the normal flow, so fabricated property records are not needed. The retired Wanderlust travel fixtures remain untouched and are not imported.
