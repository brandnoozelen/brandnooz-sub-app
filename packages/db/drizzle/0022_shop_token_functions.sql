-- Ablaufende Offline-Tokens (Shopify, Go-live 16.12.2026): Nachschlagen mit Refresh-Token und
-- Ablaufzeiten, Speichern von Token Exchange und Refresh. SECURITY DEFINER wie in 0001 (ohne Kontext).
DROP FUNCTION shop_lookup(text);
--> statement-breakpoint
CREATE FUNCTION shop_lookup(p_domain text)
  RETURNS TABLE (id uuid, access_token_encrypted text, scopes text, uninstalled_at timestamptz,
                 refresh_token_encrypted text, access_token_expires_at timestamptz,
                 refresh_token_expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT s.id, s.access_token_encrypted, s.scopes, s.uninstalled_at, s.refresh_token_encrypted,
               s.access_token_expires_at, s.refresh_token_expires_at
        FROM shops s WHERE s.domain = p_domain $$;
--> statement-breakpoint
-- Installation, Token Exchange oder Refresh: anlegen bzw. aktualisieren, Deinstallation aufheben.
CREATE FUNCTION shop_save_token(p_domain text, p_token text, p_scopes text, p_refresh text,
                                p_access_expires timestamptz, p_refresh_expires timestamptz)
  RETURNS uuid
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    INSERT INTO shops (domain, access_token_encrypted, scopes, refresh_token_encrypted,
                       access_token_expires_at, refresh_token_expires_at)
    VALUES (p_domain, p_token, p_scopes, p_refresh, p_access_expires, p_refresh_expires)
    ON CONFLICT (domain) DO UPDATE
      SET access_token_encrypted = excluded.access_token_encrypted,
          scopes = CASE WHEN excluded.scopes = '' THEN shops.scopes ELSE excluded.scopes END,
          refresh_token_encrypted = excluded.refresh_token_encrypted,
          access_token_expires_at = excluded.access_token_expires_at,
          refresh_token_expires_at = excluded.refresh_token_expires_at,
          installed_at = CASE WHEN shops.uninstalled_at IS NOT NULL THEN now() ELSE shops.installed_at END,
          uninstalled_at = NULL
    RETURNING id
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION shop_lookup(text), shop_save_token(text, text, text, text, timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abo_app') THEN
    GRANT EXECUTE ON FUNCTION shop_lookup(text), shop_save_token(text, text, text, text, timestamptz, timestamptz) TO abo_app;
  END IF;
END $$;
