/* Public shared-directory reads. Product accounts, reviews and claims stay local. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StreetBiteSharedDirectory = api;
})(typeof window === 'object' ? window : this, function () {
  'use strict';
  const DEFAULT_BASE = 'https://avavic-admin-web.onrender.com/api/public/directory';
  const KINDS = { 'Food truck': ['food_truck'], Restaurant: ['restaurant'], Cafe: ['cafe', 'coffee_shop'], Bakery: ['bakery'], Other: ['takeaway', 'food_court', 'ice_cream', 'food_venue'] };
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const safeUrl = raw => { try { const u = new URL(raw); return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password ? u.href : null; } catch { return null; } };
  const point = p => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude) && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180;
  const miles = (a, b) => { const rad = n => n * Math.PI / 180; const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2; return 3958.7613 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h)))); };
  const activeStop = (context, now) => context?.owner_managed === true && Date.parse(context.live_until) > now && point({ latitude: context.live_latitude, longitude: context.live_longitude });

  function createClient({ baseUrl = DEFAULT_BASE, fetchImpl = typeof fetch === 'function' ? fetch.bind(typeof window === 'object' ? window : null) : null, timeoutMs = 15000 } = {}) {
    const base = safeUrl(baseUrl);
    if (!base || !fetchImpl) throw new TypeError('A public directory URL and fetch implementation are required');
    async function request(path, params) {
      const url = new URL(base.replace(/\/$/, '') + path);
      url.searchParams.set('product', 'streetbite');
      for (const [key, value] of Object.entries(params || {})) if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url.href, { method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' }, signal: controller.signal });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error('The shared directory could not load. Please try again shortly.');
        const body = await response.json();
        if (body.metadata?.source !== 'avavic_shared_directory' || body.metadata?.schemaVersion !== 1 || body.metadata?.usedFallback !== false) throw new Error('The shared directory returned an unsupported response.');
        return body;
      } catch (error) {
        if (error.name === 'AbortError') throw new Error('The shared directory is taking longer than expected. Please try again.');
        if (error instanceof TypeError || error instanceof SyntaxError) throw new Error('Listings are temporarily unavailable. Please try Refresh spots again shortly.');
        throw error;
      } finally { clearTimeout(timer); }
    }
    return Object.freeze({
      async search({ latitude, longitude, radiusMiles = 10, kind = '', q = '', city, region, unpinnedOnly = false, cursor } = {}) {
        const params = { q: String(q).trim().slice(0, 100), category: (KINDS[kind] || []).join(','), limit: 200, cursor };
        if (unpinnedOnly) {
          if (!city || !region) throw new TypeError('Regional listings need an explicit city and region');
          params.city = city; params.region = region; params.category = 'food_truck'; params.includeUnpinned = true;
        }
        else {
          if (!point({ latitude, longitude }) || ![5, 10, 25].includes(Number(radiusMiles))) throw new TypeError('Choose a valid search point and radius');
          Object.assign(params, { latitude, longitude, radiusMiles });
        }
        const body = await request('/places', params);
        if (!body || !Array.isArray(body.places)) throw new Error('The shared directory returned an invalid listing response.');
        const places = body.places.filter(p => p && typeof p.id === 'string' && typeof p.canonicalId === 'string' && typeof p.name === 'string' && typeof p.kind === 'string' && p.synthetic !== true);
        return { places: unpinnedOnly ? places.filter(p => p.location_mode !== 'permanent' && p.latitude == null && p.longitude == null) : places, nextCursor: body.nextCursor || null, metadata: body.metadata };
      },
      async get(id) {
        if (typeof id !== 'string' || !id.trim() || id.length > 200) throw new TypeError('A valid directory identity is required');
        const body = await request('/places/' + encodeURIComponent(id));
        if (!body) return null;
        if (!body.place || typeof body.place.canonicalId !== 'string' || body.place.synthetic === true) return null;
        return body.place;
      },
    });
  }

  // A local context can only decorate its exact, explicitly linked native ID.
  // It cannot overwrite canonical names, addresses, websites or source evidence.
  function mergeLocalContext(shared, context, { center, now = Date.now() } = {}) {
    const linkedId = (shared.sourceLinks || []).find(link => link.product === 'streetbite')?.recordId;
    const local = context && context.id === shared.id && context.id === linkedId ? context : null;
    const result = { ...shared, data_origin: 'shared_directory', local_listing_id: local?.id || null, owner_managed: local?.owner_managed === true, is_owner: local?.is_owner === true, local_enrichment_available: !!local,
      photo_url: safeUrl(local?.photo_url), review_count: Number.isInteger(local?.review_count) && local.review_count >= 0 ? local.review_count : null,
      average_rating: Number.isFinite(Number(local?.average_rating)) && local?.average_rating != null && Number(local.average_rating) >= 1 && Number(local.average_rating) <= 5 ? Number(local.average_rating) : null,
      live_until: null, live_note: null, live_address: null, live_latitude: null, live_longitude: null,
      base_latitude: shared.latitude ?? null, base_longitude: shared.longitude ?? null,
    };
    // Do not infer ownership from a public source or leak a user/account ID.
    delete result.user_id;
    if (activeStop(local, now)) {
      Object.assign(result, { live_until: local.live_until, live_note: local.live_note || '', live_address: local.live_address || '', live_latitude: local.live_latitude, live_longitude: local.live_longitude,
        latitude: local.live_latitude, longitude: local.live_longitude, coordinate_precision: 'approximate', location_claim: 'owner_reported', location_mode: 'mobile' });
    }
    result.distance_miles = point(center) && point(result) ? miles(center, result) : null;
    return result;
  }

  function filterJoined(places, { center, radiusMiles, liveOnly = false, kind = '', q = '', now = Date.now() } = {}) {
    const needle = String(q).trim().toLocaleLowerCase('en-US');
    const unique = new Map();
    for (const place of places) {
      if (kind && place.kind !== kind) continue;
      if (needle && ![place.name, place.kind, place.cuisine, place.description, ...(place.categories || []).map(category => category.replace(/_/g, ' '))].filter(Boolean).join(' ').toLocaleLowerCase('en-US').includes(needle)) continue;
      const live = activeStop(place, now);
      if (liveOnly && !live) continue;
      if (point(place) && point(center) && miles(center, place) > radiusMiles) continue;
      if (!point(place) && liveOnly) continue;
      unique.set(place.canonicalId, place);
    }
    return [...unique.values()].sort((a, b) => (a.distance_miles ?? Infinity) - (b.distance_miles ?? Infinity) || a.name.localeCompare(b.name));
  }

  function nativeIds(places) {
    return [...new Set(places.flatMap(p => (p.sourceLinks || []).filter(l => l.product === 'streetbite' && l.recordId === p.id && UUID.test(l.recordId)).map(l => l.recordId)))];
  }
  function areaFromLabel(label) {
    const match = /^([^,]+),\s*([A-Z]{2})(?:\s+\d{5})?$/.exec(String(label));
    return match ? { city: match[1].trim(), region: match[2] } : null;
  }
  function regionalCatalogArea(label) {
    const area = areaFromLabel(label);
    // This is the existing launch catalog's explicit service-area label. It is
    // not a geocode, a current truck location or a regional inference from GPS.
    return area?.city.toLowerCase() === 'lowell' && area.region === 'MA' ? 'Merrimack Valley service area' : null;
  }
  return Object.freeze({ DEFAULT_BASE, createClient, mergeLocalContext, filterJoined, nativeIds, areaFromLabel, regionalCatalogArea, activeStop, distanceMiles: miles });
});
