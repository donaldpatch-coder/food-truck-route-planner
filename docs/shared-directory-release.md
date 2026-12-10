# Street Bite shared-directory integration — AV-40942

## Behavior

Street Bite's discovery pages read public business facts from the common AVAVIC directory at `https://avavic-admin-web.onrender.com/api/public/directory`. Each result keeps its existing Street Bite listing UUID when explicitly mapped; the canonical shared ID remains separate.

Local reviews, ownership/claim workflows, photos and temporary live stops remain in the existing Street Bite Supabase project. The new `streetbite_directory_context(uuid[])` RPC is SECURITY INVOKER and emits only the local display metadata needed for linked records. It does not return a user/account ID or replace shared names, addresses, websites or source evidence.

Live stops are discovered locally, but their business facts must resolve through the shared directory before display. A temporary stop changes the current display point and expires without modifying the canonical base location. Unpinned regional trucks stay unpinned. A published shared record whose local linked listing has been hidden is withheld immediately on Street Bite. New shared places without an existing local Street Bite mapping can be viewed and saved; local review/claim actions remain unavailable until a reviewed local link exists.

Source credits appear with results and details. The detail view links to the central `directory?place=<canonicalId>&product=streetbite` correction flow. Shared read failures display an error and clear stale results. They do not silently fall back to legacy, synthetic or unrelated listings.

## Owner changes and source feed

The additive `streetbite_shared_directory_context_feed` migration was applied to the existing `vyjquxjxjywhrtihpzwk` database. It creates:

- Protected `shared_updated_at` / `shared_was_published` listing columns stamped by SECURITY INVOKER triggers.
- A minimal withdrawals table with only formerly public listing UUIDs and timestamps. RLS restricts writes to the current owner of the matching hidden listing and its protected timestamp.
- `streetbite_shared_directory_feed(p_since timestamptz default null, p_after_id uuid default null, p_limit integer default 500)`, a SECURITY INVOKER public read function, bounded to 1000 rows.

The source feed returns public facts only. Published records contain:

```text
id, status, updatedAt, name, kind, cuisine, zip, city, address, website,
source_key, source_url, source_checked_on, source_type,
latitude, longitude, location_kind, coordinate_precision
```

`source_type` is `merchant_submission` or `directory_record`; it is a provenance label, not proof of ownership or a license grant. Coordinates remain conservatively approximate. The feed omits account IDs, reviews, photos, live stops and prose descriptions. Withdrawing a previously public listing emits exactly `{id, status:'unpublished', updatedAt}`. Republishing supersedes that tombstone. A draft that was never published has no public tombstone.

Poll in `(updatedAt,id)` order and pass both cursor values. PostgreSQL timestamps may retain microseconds; keep the exact timestamp for the next source query, while normalizing any timestamp passed into the shared foundation's ISO fact contract. Reading the feed does not establish independent verification or permission to contribute facts to OpenStreetMap. Central source policy governs storage, publication and contribution separately.

Only public-fact changes advance the shared cursor. Owner photos and temporary stop-only updates do not generate needless shared place revisions. A privileged manual hard deletion is outside this owner hide/publish path and must include explicit central retirement; the application grants no customer DELETE permission.

## Deployment and rollback

The retained Netlify project is `myfoodtruck`; the public deploy list verifies that it builds this repository's `main`, serves `thestreetbite.com`, and creates PR previews. No new hosting project, paid subscription or database was created.

Load `shared-directory-config.js` and `shared-directory.js` before `streetbite.js` on the directory and listing-management pages. The configuration's `mode:'shared'` enables the common reads. To restore the previous discovery reads, set `mode:'legacy'` and deploy that explicit change. The additive local source/context functions can remain installed during rollback; disabling common reads does not delete local accounts, listings, reviews or source history.

Merge only after the central endpoint, initial source import, source-refresh schedule and correction page are deployed and preview behavior is verified. Root coordinates the common service and source permissions. This commit does not itself deploy that service.

## Validation

Local test command:

```sh
# Test-only dependency; no runtime library or new application build is needed.
npm install --no-save --ignore-scripts --package-lock=false @electric-sql/pglite@0.5.8
node --test scripts/test-shared-directory.cjs
node --check streetbite.js
node --check shared-directory.js
```

13 tests passed before the initial PR: public query/credentials boundaries, failure/empty responses, synthetic exclusion, native-ID-only joins, canonical fact preservation, source-location precision, expiry, regional geography, local RLS, owner-only withdrawal, stable feed cursor and republishing.

Live database verification after migration: 36 published feed records, zero forbidden account/review/photo fields. Anonymous-role assertions executed inside a rolled-back transaction passed. The context RPC was checked without exposing account IDs. The security advisor reported no new findings for this change; the preexisting unrelated `public.locations` RLS/no-policy notice and leaked-password-protection notice were unchanged.

Record actual preview and production commit/deploy checks after the central endpoint is ready. Do not equate a successful SQL migration or local tests with a verified frontend cutover.

## Preview evidence

Netlify preview #3 completed from commit `2fee61dfb36cd7133b75c021bd5a4b0c09095ae4` (deploy `6b19f54de2585509b55cf9d1`), at `https://deploy-preview-3--myfoodtruck.netlify.app/`. The public deploy dashboard and GitHub status agree. The UI loaded its local product services, then showed the expected shared-read failure before the central service cutover. That check found a stranded live-feed loading message; the follow-up clears stale live cards, gives a readable retry instruction, and retains category matches during joined result filtering. The 13-test suite passes with the added network-failure and category-match assertions.

The preview has not yet passed a live shared-directory end-to-end smoke test. Production remains on the previous main commit until that test and the central deployment gate pass.

### Regional vendor preservation

The two existing unpinned trucks record `Merrimack Valley service area`, without a verified city/state or point. In the explicit Lowell, MA launch search only, Street Bite reads up to 50 published local IDs matching that exact public area label and hydrates each through the common directory. It renders those records under “Regional service areas,” preserving the source label and omitting pins and distances. This selection does not infer a town from GPS and does not attach Lowell’s regional catalog to another city.

Active owner stops use a separate, radius-scoped public local stop discovery, then central native-ID hydration and local RLS context. Moving a truck beyond its base city remains supported. No account identifiers are sent to the common service. The current two regional records need no new central batch endpoint.
