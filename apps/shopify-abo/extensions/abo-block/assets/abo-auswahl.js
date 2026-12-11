/*
 * Abo-Auswahl (brandnooz Abo, Sprint A3). Hält das Produktformular in Sync mit der Auswahl:
 * `selling_plan` und die Zeilen-Eigenschaften. Schlüssel wie in src/lib/contracts/properties.ts.
 */
(() => {
  const PROPERTY = {
    edition: "_bnz_ausgabe",
    editionLabel: "Ausgabe",
    giftEmail: "_bnz_geschenk_email",
    giftMessage: "Grußtext",
    giftFrom: "Von",
  };

  /** Heutiger Berliner Kalendertag „JJJJ-MM-TT“ – Verkaufsfenster gelten nach deutscher Zeit */
  const berlinToday = () =>
    new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

  const readJson = (root, selector) => {
    try {
      return JSON.parse(root.querySelector(selector)?.textContent || "null");
    } catch {
      return null;
    }
  };

  function productForm(root) {
    const section = root.closest(".shopify-section") || document;
    return (
      section.querySelector('form[action*="/cart/add"]') ||
      document.querySelector('form[action*="/cart/add"]')
    );
  }

  /** Verstecktes Feld im Produktformular setzen bzw. bei leerem Wert entfernen */
  function setField(form, name, value) {
    let input = form.querySelector(
      `input[type="hidden"][name="${CSS.escape(name)}"][data-bnz-abo]`,
    );
    if (!value) {
      input?.remove();
      return;
    }
    if (!input) {
      input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.dataset.bnzAbo = "";
      form.appendChild(input);
    }
    input.value = value;
  }

  function init(root) {
    if (root.dataset.bnzAboReady) return;
    root.dataset.bnzAboReady = "1";
    const form = productForm(root);
    if (!form) return;

    const config = readJson(root, "[data-bnz-abo-config]") || { editions: [], plans: {} };
    const prices = readJson(root, "[data-bnz-abo-prices]") || {};
    const money = new Intl.NumberFormat(root.dataset.locale || "de", {
      style: "currency",
      currency: root.dataset.currency || "EUR",
    });
    const radios = [...root.querySelectorAll('input[type="radio"]')];
    const editionsBox = root.querySelector("[data-editions]");
    const editionSelect = root.querySelector("[data-edition-select]");
    const editionNote = root.querySelector("[data-edition-note]");
    const giftBox = root.querySelector("[data-gift]");
    const gift = {
      email: root.querySelector("[data-gift-email]"),
      from: root.querySelector("[data-gift-from]"),
      message: root.querySelector("[data-gift-message]"),
    };

    const today = berlinToday();
    const onSale = (config.editions || [])
      .filter((e) => e.saleFrom <= today && today <= e.saleUntil)
      .sort((a, b) => a.month.localeCompare(b.month));
    for (const e of onSale) editionSelect.add(new Option(e.title, e.month));

    const selectedPlan = () => radios.find((r) => r.checked)?.value || "";
    const variantId = () => form.querySelector('[name="id"]')?.value;

    function renderPrices() {
      const variant = prices[variantId()];
      if (!variant) return;
      for (const el of root.querySelectorAll("[data-price-for]")) {
        const plan = el.dataset.priceFor;
        const price = plan ? variant.plans[plan] : variant.price;
        if (price === undefined) continue;
        el.innerHTML =
          plan && price < variant.price
            ? `<s>${money.format(variant.price / 100)}</s>${money.format(price / 100)}`
            : money.format(price / 100);
      }
    }

    function update() {
      const plan = selectedPlan();
      const meta = (config.plans || {})[plan] || {};
      const withEditions = Boolean(plan && meta.editions && onSale.length > 0);
      const isGift = Boolean(plan && meta.gift);
      editionsBox.hidden = !withEditions;
      giftBox.hidden = !isGift;

      const edition = withEditions ? onSale.find((e) => e.month === editionSelect.value) : null;
      editionNote.textContent = edition?.deliveryNote || "";

      setField(form, "selling_plan", plan);
      setField(form, `properties[${PROPERTY.edition}]`, edition?.month);
      setField(form, `properties[${PROPERTY.editionLabel}]`, edition?.title);
      setField(form, `properties[${PROPERTY.giftEmail}]`, isGift ? gift.email.value.trim() : "");
      setField(form, `properties[${PROPERTY.giftFrom}]`, isGift ? gift.from.value.trim() : "");
      setField(
        form,
        `properties[${PROPERTY.giftMessage}]`,
        isGift ? gift.message.value.trim() : "",
      );
    }

    // Vorauswahl: Abo-Pflicht oder Einstellung „Erster Abo-Plan“ → erster Plan, sonst Einmalkauf
    const preferPlan = root.dataset.requiresPlan === "true" || root.dataset.default !== "one_time";
    const initial = preferPlan ? radios.find((r) => r.value) : radios.find((r) => !r.value);
    if (initial) initial.checked = true;

    root.addEventListener("change", update);
    root.addEventListener("input", update);
    form.addEventListener("change", (event) => {
      if (event.target?.name === "id") renderPrices();
    });
    // Variantenwechsel in Themes, die das Feld per Skript ändern (ohne change-Ereignis)
    document.addEventListener("variant:change", renderPrices);
    renderPrices();
    update();
  }

  const start = () => document.querySelectorAll("[data-bnz-abo]").forEach(init);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  // Theme-Editor: Block neu gerendert
  document.addEventListener("shopify:section:load", start);
})();
