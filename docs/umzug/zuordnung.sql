-- Zuordnung Altplattform → Shopify/Abo-App. Ergebnisse in docs/umzug/Zuordnung-Edition-Shopify.xlsx eintragen.

-- 1) Box → Variante: alle Kombinationen in umzuziehenden Abos
SELECT s.edition_id,
       e.name                         AS edition_name,
       e.type                         AS edition_type,
       s.edition_upgrade_id,
       eu.name                        AS edition_upgrade_name,
       o.exclude_alcohol,
       COUNT(*)                       AS aktive_abos
FROM subscriptions s
JOIN editions e            ON e.id = s.edition_id
LEFT JOIN edition_upgrades eu ON eu.id = s.edition_upgrade_id
JOIN orders o              ON o.id = s.order_id
WHERE s.status = 'running'
   OR (s.status = 'cancelled' AND (s.cancelled_on > CURRENT_DATE
       OR s.minimum_versions_quantity > s.orders_count + 1
       OR (NOT s.prepaid AND s.cancelled_on >= CURRENT_DATE - INTERVAL '2 months')))
GROUP BY 1,2,3,4,5,6
ORDER BY aktive_abos DESC;

-- 2) Angebot → Plan: alle Angebote der Erstbestellungen umzuziehender Abos
SELECT oi.offer_id,
       f.name                         AS offer_name,
       f.type                         AS offer_type,
       f.duration,
       f.number_of_contained_versions,
       f.minimum_versions_quantity,
       f.gift,
       f.promotion_scheme,
       f.starts_on,
       f.ends_on,
       COUNT(*)                       AS aktive_abos
FROM subscriptions s
JOIN order_items oi ON oi.id = s.order_item_id
LEFT JOIN offers f  ON f.id = oi.offer_id
WHERE s.status = 'running'
   OR (s.status = 'cancelled' AND (s.cancelled_on > CURRENT_DATE
       OR s.minimum_versions_quantity > s.orders_count + 1
       OR (NOT s.prepaid AND s.cancelled_on >= CURRENT_DATE - INTERVAL '2 months')))
GROUP BY 1,2,3,4,5,6,7,8,9,10
ORDER BY aktive_abos DESC;
