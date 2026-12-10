-- AV-40942: product-local enrichment for shared public directory identities.
-- This function does not write, merge business identities, expose account IDs,
-- or copy local review/ownership data into the central directory.
CREATE OR REPLACE FUNCTION public.streetbite_directory_context(p_listing_ids uuid[])
RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id',l.id,
    'owner_managed',l.user_id IS NOT NULL,
    'is_owner',coalesce(l.user_id=(SELECT auth.uid()),false),
    'photo_url',l.photo_url,
    'review_count',(SELECT count(*) FROM public.streetbite_reviews r WHERE r.listing_id=l.id AND r.is_public),
    'average_rating',(SELECT round(avg(r.rating),1) FROM public.streetbite_reviews r WHERE r.listing_id=l.id AND r.is_public),
    'live_until',CASE WHEN l.user_id IS NOT NULL AND l.live_until>now() THEN l.live_until END,
    'live_note',CASE WHEN l.user_id IS NOT NULL AND l.live_until>now() THEN l.live_note END,
    'live_address',CASE WHEN l.user_id IS NOT NULL AND l.live_until>now() THEN l.live_address END,
    'live_latitude',CASE WHEN l.user_id IS NOT NULL AND l.live_until>now() THEN l.live_latitude END,
    'live_longitude',CASE WHEN l.user_id IS NOT NULL AND l.live_until>now() THEN l.live_longitude END
  )
  FROM public.streetbite_listings l
  WHERE l.status='published'
    AND cardinality(p_listing_ids) BETWEEN 1 AND 200
    AND l.id=ANY(p_listing_ids)
  ORDER BY l.id;
$$;
REVOKE ALL ON FUNCTION public.streetbite_directory_context(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.streetbite_directory_context(uuid[]) TO anon,authenticated;

-- A service refresh cursor is distinct from the source's factual observation date.
-- Existing owner INSERT/UPDATE column grants intentionally do not grant either
-- protected column below. Their values are assigned by these invoker triggers.
ALTER TABLE public.streetbite_listings
  ADD COLUMN IF NOT EXISTS shared_updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS shared_was_published boolean NOT NULL DEFAULT false;
UPDATE public.streetbite_listings SET shared_was_published=true
  WHERE status='published' AND NOT shared_was_published;
CREATE INDEX IF NOT EXISTS streetbite_shared_cursor_idx ON public.streetbite_listings(shared_updated_at,id);

CREATE TABLE IF NOT EXISTS public.streetbite_shared_directory_withdrawals (
  id uuid PRIMARY KEY,
  updated_at timestamptz NOT NULL
);
ALTER TABLE public.streetbite_shared_directory_withdrawals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.streetbite_shared_directory_withdrawals FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.streetbite_shared_directory_withdrawals TO anon,authenticated;
GRANT INSERT(id,updated_at),UPDATE(updated_at) ON public.streetbite_shared_directory_withdrawals TO authenticated;
CREATE POLICY "Public formerly published listing identities" ON public.streetbite_shared_directory_withdrawals
  FOR SELECT TO anon,authenticated USING(true);
CREATE POLICY "Owners record their own withdrawal" ON public.streetbite_shared_directory_withdrawals
  FOR INSERT TO authenticated WITH CHECK(EXISTS(
    SELECT 1 FROM public.streetbite_listings l
    WHERE l.id=streetbite_shared_directory_withdrawals.id
      AND l.user_id=(SELECT auth.uid()) AND l.status='hidden'
      AND l.shared_was_published AND l.shared_updated_at=streetbite_shared_directory_withdrawals.updated_at
  ));
CREATE POLICY "Owners update their own withdrawal" ON public.streetbite_shared_directory_withdrawals
  FOR UPDATE TO authenticated USING(EXISTS(
    SELECT 1 FROM public.streetbite_listings l WHERE l.id=streetbite_shared_directory_withdrawals.id AND l.user_id=(SELECT auth.uid())
  )) WITH CHECK(EXISTS(
    SELECT 1 FROM public.streetbite_listings l
    WHERE l.id=streetbite_shared_directory_withdrawals.id
      AND l.user_id=(SELECT auth.uid()) AND l.status='hidden'
      AND l.shared_was_published AND l.shared_updated_at=streetbite_shared_directory_withdrawals.updated_at
  ));

CREATE OR REPLACE FUNCTION public.streetbite_stamp_shared_change()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.shared_updated_at=clock_timestamp();
    NEW.shared_was_published=(NEW.status='published');
  ELSE
    NEW.shared_was_published=OLD.shared_was_published OR NEW.status='published';
    IF ROW(NEW.name,NEW.kind,NEW.cuisine,NEW.zip,NEW.city,NEW.address,NEW.website,NEW.status,NEW.source_key,NEW.source_url,NEW.source_checked_on,NEW.latitude,NEW.longitude,NEW.location_kind)
      IS DISTINCT FROM ROW(OLD.name,OLD.kind,OLD.cuisine,OLD.zip,OLD.city,OLD.address,OLD.website,OLD.status,OLD.source_key,OLD.source_url,OLD.source_checked_on,OLD.latitude,OLD.longitude,OLD.location_kind) THEN
      NEW.shared_updated_at=clock_timestamp();
    ELSE
      NEW.shared_updated_at=OLD.shared_updated_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.streetbite_stamp_shared_change() FROM PUBLIC;
CREATE TRIGGER streetbite_shared_change_stamp BEFORE INSERT OR UPDATE ON public.streetbite_listings
  FOR EACH ROW EXECUTE FUNCTION public.streetbite_stamp_shared_change();

CREATE OR REPLACE FUNCTION public.streetbite_record_shared_withdrawal()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NEW.status='hidden' AND NEW.shared_was_published THEN
    INSERT INTO public.streetbite_shared_directory_withdrawals(id,updated_at) VALUES(NEW.id,NEW.shared_updated_at)
      ON CONFLICT(id) DO UPDATE SET updated_at=EXCLUDED.updated_at;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.streetbite_record_shared_withdrawal() FROM PUBLIC;
CREATE TRIGGER streetbite_shared_withdrawal AFTER UPDATE ON public.streetbite_listings
  FOR EACH ROW EXECUTE FUNCTION public.streetbite_record_shared_withdrawal();

CREATE OR REPLACE FUNCTION public.streetbite_shared_directory_feed(
  p_since timestamptz DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 500
)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  WITH changes AS (
    SELECT l.id,l.shared_updated_at AS changed_at,
      jsonb_build_object('id',l.id,'status','published','updatedAt',l.shared_updated_at,
        'name',l.name,'kind',l.kind,'cuisine',l.cuisine,'zip',l.zip,'city',l.city,'address',l.address,
        'website',l.website,'source_key',l.source_key,'source_url',l.source_url,'source_checked_on',l.source_checked_on,
        'source_type',CASE WHEN l.user_id IS NOT NULL THEN 'merchant_submission' ELSE 'directory_record' END,
        'latitude',l.latitude,'longitude',l.longitude,'location_kind',l.location_kind,
        'coordinate_precision',CASE WHEN l.latitude IS NOT NULL AND l.longitude IS NOT NULL THEN 'approximate' ELSE 'unknown' END
      ) AS payload
    FROM public.streetbite_listings l WHERE l.status='published'
    UNION ALL
    SELECT w.id,w.updated_at,jsonb_build_object('id',w.id,'status','unpublished','updatedAt',w.updated_at)
    FROM public.streetbite_shared_directory_withdrawals w
    WHERE NOT EXISTS(SELECT 1 FROM public.streetbite_listings l WHERE l.id=w.id AND l.status='published')
  )
  SELECT payload FROM changes
  WHERE p_limit BETWEEN 1 AND 1000 AND
    (p_since IS NULL OR changed_at>p_since OR (changed_at=p_since AND (p_after_id IS NULL OR id>p_after_id)))
  ORDER BY changed_at,id LIMIT greatest(0,least(coalesce(p_limit,0),1000));
$$;
REVOKE ALL ON FUNCTION public.streetbite_shared_directory_feed(timestamptz,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.streetbite_shared_directory_feed(timestamptz,uuid,integer) TO anon,authenticated;
