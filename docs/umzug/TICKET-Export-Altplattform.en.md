# Export box subscriptions from brandnooz.de for the move to the Shopify subscription app

**Type:** Task · **Team:** Rails (brandnooz.de) · **Sprint:** before A9 (migration) · **Templates:** `docs/umzug/` in the repo `brandnoozelen/brandnooz-sub-app`

## Background

We are moving the box subscriptions from the Rails platform to the new Shopify subscription app. Each subscription becomes a Shopify contract there. Customers keep being charged where their payment authorisation already lives (PayPal, Adyen or GoCardless), so no customer has to enter new payment details.
For this, the app needs an export of every subscription that moves, plus a list of the editions and offers in use.

## Tasks

1. **Mapping lists** (do these first; they contain no customer data): run the two queries in `zuordnung.sql`. Deliver the results as CSV or enter them in `Zuordnung-Edition-Shopify.xlsx`. The queries return:
   - every combination of edition, upgrade and `exclude_alcohol`, with the number of subscriptions
   - the offers (`offers`) of the original orders, with the number of subscriptions
2. **Export task** (Rake or similar) that produces two files, exactly as described in `Export-Altplattform-Vorlage.xlsx`:
   - `abos.csv`: one row per subscription, 77 columns
   - `pausen.csv`: one row per pause (`subscription_on_hold_periods`). Include current and future pauses, plus every pause since 1 November of the previous year.
3. **Sample export** of about 50 mixed subscriptions. Include all three payment methods, prepaid, gift, cancelled with the minimum term still open, paused, no alcohol, and with an upgrade.
4. **Full export** on demand, run several times: once before each migration cohort, and once on the cut-over date after the last billing run.

## Selection

- `status = 'running'`
- `status = 'cancelled'` if one of these is true:
  - `cancelled_on` is in the future
  - the minimum term is still open (`minimum_versions_quantity > orders_count + 1`)
  - the subscription can still be reactivated (`reactivation_possible?`)
- **Exclude:** `withdrawn`, `ended`, brandnooz Prime (`customer_upgrades`), `campaign_subscriptions`
- Run `update_validity` first so that `exported_parcels_counter` is up to date.

## Points to watch

- **`next_charge_date` and `next_version_id`** are not stored. Calculate them the way `order_pending_version` does, and take current pauses into account.
- **Payment references** come from the profile of the original order (`orders.payment_profile_id`). Split the values from `provider_references` and `vault_token` into separate columns:
  - PayPal: `B-…`
  - Adyen: `shopper_reference` and `storedPaymentMethodId`
  - GoCardless: `CU…` and `MD…`

  Copy `shopper_reference` and `shopper_email` exactly as they are, including for imported legacy records.

- **Addresses:** use the addresses stored on the subscription, decrypted.
- **`counted_orders`** is the same as `currently_counting_orders`: it includes the original order if paid, and leaves out withdrawn or cancelled orders.
- **Format:** CSV as defined in RFC 4180, UTF-8, comma as separator. Dates as `YYYY-MM-DD`, amounts in cents, booleans as `true`/`false`. Use the column names exactly as in the template.
- **Never** export a full IBAN, card number, CVC or API key.

## Important: revoke nothing

After the move, the Rails platform **only stops billing** the migrated subscriptions from the cut-over date. Nothing may be revoked:

- do not cancel any GoCardless mandates
- do not delete any Adyen tokens
- do not end any PayPal agreements
- do not send any cancellation emails

The app keeps charging with exactly these authorisations. Switching off billing is a separate ticket, but this rule already applies to all tests.

## Handover and data protection

The files contain personal data. Hand them over encrypted only: by SFTP to the app server, or as an encrypted ZIP with the password sent through a separate channel. **Never send them in plain text by email or Slack.** We delete the files after the import.

## Questions (please answer with the sample export)

1. What does `provider_references` look like for each provider? Please send one example per provider with the values masked.
2. Pause counter: does the "from 1 November of the previous year" rule still apply, or should it count by calendar year from now on?
3. Are there still pending surprise boxes (`queued_subscriber_items` with status pending)? What should happen to them?
4. Is `orders.ship_within_subscription_id` ("ship products with the subscription") still in use?

## Acceptance criteria

- [ ] Mapping lists (queries 1 and 2) delivered
- [ ] The sample export passes the app's dry run without errors. Every required field is filled and every combination finds its mapping.
- [ ] The number of subscriptions in the export matches the Rails platform, per status and per payment method.
- [ ] The full export can be regenerated at any time and takes less than 30 minutes.
- [ ] Questions 1–4 are answered.

## Attachments

The templates are in German. Column names and SQL are in English.

- `docs/umzug/Export-Altplattform-Vorlage.xlsx`: fields, sources, rules, template with examples
- `docs/umzug/abos-vorlage.csv`, `pausen-vorlage.csv`
- `docs/umzug/zuordnung.sql`, `Zuordnung-Edition-Shopify.xlsx`
- `docs/altplattform/ALTPLATTFORM-ABO-MODELL.md`: how the app uses each field
