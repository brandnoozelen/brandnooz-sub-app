-- Trennung je Shop per Row-Level-Security (CLAUDE.md Regel 1; Vorbild: wawisys 0001_rls.sql).
--
-- Die App verbindet als abo_app (kein Tabellenbesitzer, kein BYPASSRLS) und setzt pro Transaktion
-- app.shop_id (client.ts, withShop). Ohne Kontext liefert app_shop_id() NULL – dann ist jede
-- fachliche Tabelle leer und nicht beschreibbar.

CREATE FUNCTION app_shop_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.shop_id', true), '')::uuid $$;
--> statement-breakpoint

ALTER TABLE "shops" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "shops"
  USING ("id" = app_shop_id()) WITH CHECK ("id" = app_shop_id());
--> statement-breakpoint

ALTER TABLE "webhook_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "webhook_events"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint

ALTER TABLE "jobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON "jobs"
  USING ("shop_id" = app_shop_id()) WITH CHECK ("shop_id" = app_shop_id());
--> statement-breakpoint

-- Shop über die Domain nachschlagen (Webhook, Token Exchange) – vor dem Shop-Kontext.
CREATE FUNCTION shop_lookup(p_domain text)
  RETURNS TABLE (id uuid, access_token_encrypted text, scopes text, uninstalled_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT s.id, s.access_token_encrypted, s.scopes, s.uninstalled_at FROM shops s WHERE s.domain = p_domain $$;
--> statement-breakpoint

-- Installation / neues Offline-Token: anlegen oder aktualisieren, Deinstallation aufheben.
CREATE FUNCTION shop_install(p_domain text, p_token text, p_scopes text)
  RETURNS uuid
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    INSERT INTO shops (domain, access_token_encrypted, scopes)
    VALUES (p_domain, p_token, p_scopes)
    ON CONFLICT (domain) DO UPDATE
      SET access_token_encrypted = excluded.access_token_encrypted,
          scopes = excluded.scopes,
          installed_at = CASE WHEN shops.uninstalled_at IS NOT NULL THEN now() ELSE shops.installed_at END,
          uninstalled_at = NULL
    RETURNING id
  $$;
--> statement-breakpoint

-- Nächsten Job holen (Worker, ohne Shop-Kontext): ältester fälliger „queued“ oder ein „running“,
-- dessen Sperre älter als 15 Minuten ist (Prozess abgestürzt). SKIP LOCKED: Mehrere Worker greifen
-- nie denselben Job. Quelle: wawisys 0011_jobs_rls.sql, Abo-App: run_after statt Erstellzeit.
CREATE FUNCTION claim_job(p_types text[])
  RETURNS TABLE (id uuid, shop_id uuid, type text, payload jsonb, attempts integer)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
BEGIN
  UPDATE jobs SET status = 'failed', error = 'Abgebrochen nach Absturz (5 Versuche)', finished_at = now()
    WHERE jobs.status = 'running' AND jobs.locked_at < now() - interval '15 minutes' AND jobs.attempts >= 5;

  RETURN QUERY
  UPDATE jobs j SET status = 'running', locked_at = now(), attempts = j.attempts + 1
  WHERE j.id = (
    SELECT c.id FROM jobs c
    WHERE c.type = ANY (p_types)
      AND ((c.status = 'queued' AND c.run_after <= now())
        OR (c.status = 'running' AND c.locked_at < now() - interval '15 minutes'))
    ORDER BY c.run_after
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING j.id, j.shop_id, j.type, j.payload, j.attempts;
END $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION shop_lookup(text), shop_install(text, text, text), claim_job(text[]) FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abo_app') THEN
    GRANT EXECUTE ON FUNCTION shop_lookup(text), shop_install(text, text, text), claim_job(text[]), app_shop_id() TO abo_app;
  END IF;
END $$;
