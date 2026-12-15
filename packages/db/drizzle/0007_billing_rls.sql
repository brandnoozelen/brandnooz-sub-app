-- Trennung je Shop für den Mail-Ausgang (CLAUDE.md Regel 1). rls.db.test.ts prüft, dass keine fehlt.
ALTER TABLE "mails" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "mails"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint

-- Wiederkehrender Job je installiertem Shop (Planer der Abrechnung, A4), ohne Shop-Kontext.
-- Legt nur an, wenn für den Shop keiner wartet oder läuft und der letzte älter als p_every ist –
-- der Worker darf die Funktion also beliebig oft aufrufen. Gibt die Zahl neuer Jobs zurück.
CREATE FUNCTION enqueue_shop_jobs(p_type text, p_every interval)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
DECLARE
  n integer;
BEGIN
  INSERT INTO jobs (shop_id, type)
  SELECT s.id, p_type FROM shops s
  WHERE s.uninstalled_at IS NULL AND s.access_token_encrypted IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM jobs j
      WHERE j.shop_id = s.id AND j.type = p_type
        AND (j.status IN ('queued', 'running') OR j.created_at > now() - p_every)
    );
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION enqueue_shop_jobs(text, interval) FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abo_app') THEN
    GRANT EXECUTE ON FUNCTION enqueue_shop_jobs(text, interval) TO abo_app;
  END IF;
END $$;
