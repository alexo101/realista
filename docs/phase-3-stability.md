# Phase 3 operations

Run `POST /api/admin/fix-geocoding` with a platform-admin session, a CSRF token,
and JSON `{"dryRun":true}` before applying a repair. The job pages through
listings by UUID and returns attempted, updated, failed and would-update counts
with per-UUID failures. Dry runs call Google Maps using `GOOGLE_MAPS_API_KEY`
but do not write; they still consume geocoding quota. Omit `dryRun` or use
`false` to apply the changes.

Migration `0027_favorite_uniqueness` keeps the lowest-ID row per favorite pair,
then adds a unique index to each table. It holds write locks on the three tables
until the migration commits. Favorite POSTs accept `{"favorite":true}` to add
or `{"favorite":false}` to remove idempotently; omitting the field still toggles.

JSON and URL-encoded bodies have a 1 MB limit. The existing JSON avatar and
agency-logo edits have an 8 MB limit, including base64 overhead. Multipart image
and document endpoints retain their existing separate limits.

## Authenticated writes newly covered by CSRF

All paths below are relative to `/api`.

| Method | Path |
| --- | --- |
| POST | `/auth/logout` |
| POST | `/clients/send-properties` |
| PATCH | `/clients/:clientId/property-statuses/:propertyUuid` |
| PATCH, DELETE | `/clients/:clientId/linked-properties/:propertyUuid` |
| POST | `/clients/favorites/agents/:agentUuid`, `/clients/favorites/agencies/:agencyUuid`, `/clients/favorites/properties/:propertyId` |
| POST | `/property-visit-requests` |
| PATCH | `/property-visit-requests/:id/status` |
| POST | `/agent-events`, `/agent-tasks` |
| PATCH, DELETE | `/agent-events/:id`, `/agent-tasks/:id` |
| PUT | `/clients/:clientId/profile` |
| POST | `/saved-searches` |
| PUT, DELETE | `/saved-searches/:id` |
| POST | `/appointments` |
| PATCH, DELETE | `/appointments/:id` |
| PATCH | `/inquiries/:id/status` |
| POST | `/agents/:identifier/review-request`, `/review-requests`, `/reviews/:id/respond`, `/reviews/:id/pin` |
| POST | `/agencies` (registration is disabled) |
| POST | `/conversations/:conversationId/messages` |
| PATCH | `/conversations/:conversationId/read` |
| POST, DELETE | `/conversations/:inquiryId/pin` |
| PATCH | `/networks/:id` |
| POST, DELETE | `/networks/:id/agencies/:agencyId` |
| PATCH | `/properties/:uuid/management-status` |
| POST | `/properties/:uuid/contracts`, `/properties/:uuid/payments`, `/properties/:uuid/documents`, `/properties/:uuid/incidents`, `/properties/:uuid/communications` |
| PATCH | `/properties/:uuid/contracts/:id` |
| PATCH, DELETE | `/properties/:uuid/payments/:id`, `/properties/:uuid/incidents/:id`, `/properties/:uuid/communications/:id` |
| DELETE | `/properties/:uuid/documents/:id` |
| POST | `/incidents/:id/updates` |
| POST | `/work-sessions/clock-in`, `/work-sessions/break-start`, `/work-sessions/break-end`, `/work-sessions/clock-out` |
| PUT | `/absence-approvers/:agentId` |
| POST | `/absence-requests` |
| PATCH, DELETE | `/absence-requests/:id` |

The middleware also checks these methods on otherwise public routes when a
logged-in session is present. Anonymous login, registration, password recovery,
claim initiation and public submissions still work without a session token.
