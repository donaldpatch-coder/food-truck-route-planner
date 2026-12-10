const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { PGlite } = require('@electric-sql/pglite');
const api = require('../shared-directory.js');
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-12-10T00:00:00Z');
const META = { source: 'avavic_shared_directory', schemaVersion: 1, usedFallback: false };
const base = () => ({ id: ID, canonicalId: 'canonical-1', name: 'Fictional Test Cafe', kind: 'Cafe', website: 'https://example.org', address: 'Example address', city: 'Lowell, MA', latitude: 42.64, longitude: -71.31, coordinate_precision: 'approximate', location_mode: 'permanent', sourceLinks: [{ product: 'streetbite', recordId: ID }], provenance: [{ sourceId: 'fixture', attributionText: 'Fictional test source' }] });
const center = { latitude: 42.64, longitude: -71.31 };

test('shared request uses the fixed product, bounded category/radius and no account credentials', async () => {
  let request;
  const client = api.createClient({ fetchImpl: async (url, options) => { request = { url: new URL(url), options }; return { ok: true, json: async () => ({ places: [base()], metadata: META, nextCursor: null }) }; } });
  const result = await client.search({ ...center, radiusMiles: 10, kind: 'Cafe', q: 'coffee' });
  assert.equal(request.url.searchParams.get('product'), 'streetbite');
  assert.equal(request.url.searchParams.get('category'), 'cafe,coffee_shop');
  assert.equal(request.url.searchParams.get('radiusMiles'), '10');
  assert.equal(request.options.credentials, 'omit');
  assert.equal(request.options.referrerPolicy, 'no-referrer');
  assert.deepEqual(Object.keys(request.options.headers), ['Accept']);
  assert.equal(result.places[0].id, ID);
});

test('an empty shared result stays empty and failures do not silently fetch a legacy directory', async () => {
  let calls = 0;
  const client = api.createClient({ fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ places: [], metadata: META }) }; } });
  assert.deepEqual((await client.search({ ...center })).places, []);
  assert.equal(calls, 1);
  const down = api.createClient({ fetchImpl: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(down.search({ ...center }), /could not load/);
  const networkFailure = api.createClient({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(networkFailure.search({ ...center }), /temporarily unavailable/);
  const malformed = api.createClient({ fetchImpl: async () => ({ ok: true, json: async () => ({ places: [], metadata: { ...META, usedFallback: true } }) }) });
  await assert.rejects(malformed.search({ ...center }), /unsupported response/);
});

test('synthetic listing results are not shown and 404 lookups remain missing', async () => {
  const client = api.createClient({ fetchImpl: async () => ({ ok: true, json: async () => ({ places: [{ ...base(), synthetic: true }, base()], metadata: META }) }) });
  assert.equal((await client.search({ ...center })).places.length, 1);
  const missing = api.createClient({ fetchImpl: async () => ({ ok: false, status: 404 }) });
  assert.equal(await missing.get(ID), null);
  await assert.rejects(missing.search({ ...center }), /invalid listing/);
});

test('local context decorates only an exact native link and cannot overwrite shared public facts', () => {
  const row = base();
  const context = { id: ID, user_id: 'private-account', name: 'Wrong local name', website: 'https://wrong.example', owner_managed: true, is_owner: false, review_count: 3, average_rating: 4.5, photo_url: 'https://example.org/photo.jpg' };
  const result = api.mergeLocalContext(row, context, { center, now: NOW });
  assert.equal(result.name, row.name);assert.equal(result.website, row.website);
  assert.equal(result.review_count, 3);assert.equal(result.average_rating, 4.5);
  assert.equal(result.user_id, undefined);assert.equal(result.local_listing_id, ID);
  const mismatch = api.mergeLocalContext(row, { ...context, id: OTHER }, { center, now: NOW });
  assert.equal(mismatch.local_listing_id, null);assert.equal(mismatch.owner_managed, false);assert.equal(mismatch.review_count, null);
  const unlinked = api.mergeLocalContext({ ...row, sourceLinks: [] }, context, { center, now: NOW });
  assert.equal(unlinked.local_listing_id, null);
});

test('unknown ratings remain unknown and unsafe product-local photos are rejected', () => {
  const result = api.mergeLocalContext(base(), { id: ID, review_count: null, average_rating: null, photo_url: 'javascript:alert(1)' }, { center, now: NOW });
  assert.equal(result.review_count, null);assert.equal(result.average_rating, null);assert.equal(result.photo_url, null);
});

test('an active owner stop overrides only current display position and expires at its boundary', () => {
  const context = { id: ID, owner_managed: true, live_until: '2026-12-10T01:00:00Z', live_latitude: 42.645, live_longitude: -71.315, live_address: 'Fictional stop' };
  const current = api.mergeLocalContext(base(), context, { center, now: NOW });
  assert.equal(current.latitude, context.live_latitude);assert.equal(current.base_latitude, 42.64);
  assert.equal(current.coordinate_precision, 'approximate');assert.equal(current.location_claim, 'owner_reported');
  const expired = api.mergeLocalContext(base(), context, { center, now: Date.parse(context.live_until) });
  assert.equal(expired.live_until, null);assert.equal(expired.latitude, 42.64);
  const unowned = api.mergeLocalContext(base(), { ...context, owner_managed: false }, { center, now: NOW });
  assert.equal(unowned.live_until, null);
});

test('regional queries require explicit geography and keep unpinned trucks unpinned', async () => {
  let requested;
  const truck = { ...base(), kind: 'Food truck', latitude: null, longitude: null, location_mode: 'service_area' };
  const client = api.createClient({ fetchImpl: async url => { requested = new URL(url); return { ok: true, json: async () => ({ places: [base(), truck], metadata: META }) }; } });
  const result = await client.search({ unpinnedOnly: true, city: 'Lowell', region: 'MA' });
  assert.equal(requested.searchParams.get('includeUnpinned'), 'true');
  assert.equal(requested.searchParams.get('category'), 'food_truck');
  assert.equal(result.places.length, 1);assert.equal(result.places[0].latitude, null);
  await assert.rejects(client.search({ unpinnedOnly: true }), /explicit city/);
  assert.deepEqual(api.areaFromLabel('Lowell, MA 01852'), { city: 'Lowell', region: 'MA' });
  assert.equal(api.areaFromLabel('your location'), null);
  assert.equal(api.regionalCatalogArea('Lowell, MA 01852'), 'Merrimack Valley service area');
  assert.equal(api.regionalCatalogArea('Boston, MA'), null);
  assert.equal(api.regionalCatalogArea('your location'), null);
  assert.equal(api.regionalCatalogArea('Lowell, IN'), null);
});

test('joined filters enforce radius, category, live expiry and canonical identity deduplication', () => {
  const near = api.mergeLocalContext(base(), { id: ID, owner_managed: true, live_until: '2026-12-10T01:00:00Z', live_latitude: 42.64, live_longitude: -71.31 }, { center, now: NOW });
  const far = { ...near, canonicalId: 'far', latitude: 40, longitude: -70 };
  const expired = { ...near, canonicalId: 'expired', live_until: '2026-12-09T23:59:00Z' };
  const output = api.filterJoined([near, near, far, expired], { center, radiusMiles: 5, liveOnly: true, kind: 'Cafe', q: 'test', now: NOW });
  assert.deepEqual(output.map(p => p.canonicalId), ['canonical-1']);
  const categoryMatch = { ...near, name: 'Example Cafe', categories: ['coffee_shop'] };
  assert.deepEqual(api.filterJoined([categoryMatch], { center, radiusMiles: 5, q: 'coffee' }).map(p => p.canonicalId), ['canonical-1']);
});

test('native IDs are taken from explicit product mappings, never matching names or canonical IDs', () => {
  assert.deepEqual(api.nativeIds([base(), base(), { ...base(), sourceLinks: [] }, { ...base(), id: OTHER }]), [ID]);
});

test('the SQL context honors RLS and emits only approved local decoration', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon,authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
    CREATE TABLE public.streetbite_listings(id uuid PRIMARY KEY,user_id uuid,status text,photo_url text,live_until timestamptz,live_note text,live_address text,live_latitude double precision,live_longitude double precision);
    CREATE TABLE public.streetbite_reviews(id uuid PRIMARY KEY,listing_id uuid,rating integer,is_public boolean);
    ALTER TABLE public.streetbite_listings ENABLE ROW LEVEL SECURITY; ALTER TABLE public.streetbite_reviews ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.streetbite_listings,public.streetbite_reviews TO anon,authenticated;
    CREATE POLICY listings_public ON public.streetbite_listings FOR SELECT TO anon,authenticated USING(status='published' OR user_id=auth.uid());
    CREATE POLICY listings_owner_update ON public.streetbite_listings FOR UPDATE TO authenticated USING(user_id=auth.uid()) WITH CHECK(user_id=auth.uid());
    CREATE POLICY reviews_public ON public.streetbite_reviews FOR SELECT TO anon,authenticated USING(is_public);
    INSERT INTO public.streetbite_listings VALUES('${ID}','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','published','https://example.org/photo.jpg',now()+interval '1 hour','Fictional lunch','Example Street',42.64,-71.31),('${OTHER}',null,'hidden','',null,null,null,null,null);
    INSERT INTO public.streetbite_reviews VALUES('33333333-3333-4333-8333-333333333333','${ID}',5,true),('44444444-4444-4444-8444-444444444444','${ID}',1,false);
    ALTER TABLE public.streetbite_listings ADD COLUMN name text DEFAULT 'Fictional Test Cafe',ADD COLUMN kind text DEFAULT 'Cafe',ADD COLUMN cuisine text DEFAULT 'Coffee',ADD COLUMN zip text DEFAULT '01852',ADD COLUMN city text DEFAULT 'Lowell, MA',ADD COLUMN address text DEFAULT 'Example address',ADD COLUMN website text DEFAULT 'https://example.org',ADD COLUMN source_key text,ADD COLUMN source_url text DEFAULT 'https://example.org',ADD COLUMN source_checked_on date DEFAULT '2026-12-09',ADD COLUMN latitude double precision DEFAULT 42.64,ADD COLUMN longitude double precision DEFAULT -71.31,ADD COLUMN location_kind text DEFAULT 'street_address';
    GRANT UPDATE(name,status,live_until) ON public.streetbite_listings TO authenticated;
    INSERT INTO public.streetbite_listings(id,user_id,status) VALUES('55555555-5555-4555-8555-555555555555','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','published');`);
  await db.exec(await fs.readFile(new URL('../streetbite-shared-directory.sql', 'file://' + __filename), 'utf8'));
  await db.exec('SET ROLE anon');
  const rows = (await db.query('SELECT * FROM public.streetbite_directory_context($1::uuid[])', [[ID, OTHER]])).rows.map(row => row.streetbite_directory_context);
  assert.equal(rows.length, 1);assert.equal(rows[0].id, ID);assert.equal(rows[0].review_count, 1);assert.equal(Number(rows[0].average_rating), 5);
  assert.equal(rows[0].owner_managed, true);assert.equal(rows[0].is_owner, false);assert.equal(rows[0].user_id, undefined);assert.equal(rows[0].name, undefined);
  const overLimit = (await db.query('SELECT * FROM public.streetbite_directory_context($1::uuid[])', [Array(201).fill(ID)])).rows;
  assert.equal(overLimit.length, 0);
  await db.exec('RESET ROLE');
  const meta = (await db.query("SELECT prosecdef,proconfig FROM pg_proc WHERE proname='streetbite_directory_context'")).rows[0];
  assert.equal(meta.prosecdef, false);
  await db.exec("UPDATE public.streetbite_listings SET live_until=now()-interval '1 second'; SET ROLE authenticated; SELECT set_config('test.uid','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false)");
  const expired = (await db.query('SELECT * FROM public.streetbite_directory_context($1::uuid[])', [[ID]])).rows[0].streetbite_directory_context;
  assert.equal(expired.is_owner, true);assert.equal(expired.live_until, null);assert.equal(expired.live_latitude, null);

  await t.test('public change feed publishes only facts and paginates equal timestamp rows without dropping IDs', async () => {
    await db.exec('RESET ROLE; SET ROLE anon');
    const first=(await db.query('SELECT * FROM public.streetbite_shared_directory_feed(null,null,1)')).rows[0].streetbite_shared_directory_feed;
    assert.equal(first.status,'published');assert.equal(first.coordinate_precision,'approximate');
    for(const key of ['user_id','owner_managed','is_owner','photo_url','review_count','live_latitude','description'])assert.equal(first[key],undefined);
    const second=(await db.query('SELECT * FROM public.streetbite_shared_directory_feed($1,$2,1)',[first.updatedAt,first.id])).rows[0].streetbite_shared_directory_feed;
    assert.notEqual(first.id,second.id);
    assert.equal((await db.query('SELECT * FROM public.streetbite_shared_directory_feed(null,null,1001)')).rows.length,0);
  });
  await t.test('owner hiding produces only a minimal tombstone and republishing supersedes it', async () => {
    await db.exec("RESET ROLE; SET ROLE authenticated; SELECT set_config('test.uid','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false)");
    await assert.rejects(db.query('UPDATE public.streetbite_listings SET shared_was_published=false WHERE id=$1',[ID]),/permission denied/i);
    await db.query("UPDATE public.streetbite_listings SET status='hidden' WHERE id=$1",[ID]);
    await db.exec('RESET ROLE; SET ROLE anon');
    const hidden=(await db.query('SELECT * FROM public.streetbite_shared_directory_feed(null,null,1000)')).rows.map(r=>r.streetbite_shared_directory_feed).find(r=>r.id===ID);
    assert.deepEqual(Object.keys(hidden).sort(),['id','status','updatedAt']);assert.equal(hidden.status,'unpublished');
    assert.equal((await db.query('SELECT * FROM public.streetbite_directory_context($1::uuid[])',[[ID]])).rows.length,0);
    await assert.rejects(db.query('INSERT INTO public.streetbite_shared_directory_withdrawals(id,updated_at) VALUES($1,now())',[OTHER]),/permission denied/i);
    await db.exec("RESET ROLE; SET ROLE authenticated; SELECT set_config('test.uid','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',false)");
    await assert.rejects(db.query('INSERT INTO public.streetbite_shared_directory_withdrawals(id,updated_at) VALUES($1,now())',[OTHER]),/row-level security/i);
    assert.equal((await db.query('UPDATE public.streetbite_shared_directory_withdrawals SET updated_at=now() WHERE id=$1 RETURNING id',[ID])).rows.length,0);
    await db.exec("SELECT set_config('test.uid','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false)");
    await db.query("UPDATE public.streetbite_listings SET status='published' WHERE id=$1",[ID]);
    await db.exec('RESET ROLE; SET ROLE anon');
    const published=(await db.query('SELECT * FROM public.streetbite_shared_directory_feed(null,null,1000)')).rows.map(r=>r.streetbite_shared_directory_feed).filter(r=>r.id===ID);
    assert.equal(published.length,1);assert.equal(published[0].status,'published');
  });
  await t.test('live-stop-only changes do not advance the shared public-facts cursor', async () => {
    await db.exec("RESET ROLE; SET ROLE authenticated; SELECT set_config('test.uid','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false)");
    const before=(await db.query('SELECT shared_updated_at FROM public.streetbite_listings WHERE id=$1',[ID])).rows[0].shared_updated_at;
    await db.query("UPDATE public.streetbite_listings SET live_until=now()+interval '20 minutes' WHERE id=$1",[ID]);
    const after=(await db.query('SELECT shared_updated_at FROM public.streetbite_listings WHERE id=$1',[ID])).rows[0].shared_updated_at;
    assert.equal(before.toISOString(),after.toISOString());
    await db.query("UPDATE public.streetbite_listings SET name='Fictional corrected cafe' WHERE id=$1",[ID]);
    const changed=(await db.query('SELECT shared_updated_at FROM public.streetbite_listings WHERE id=$1',[ID])).rows[0].shared_updated_at;
    assert(changed>after);
  });
});
