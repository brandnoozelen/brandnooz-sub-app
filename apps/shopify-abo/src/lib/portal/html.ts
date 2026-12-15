/*
 * HTML für das Kundenportal. Die Antwort geht als application/liquid durch den App-Proxy: Shopify
 * rendert sie im Theme (Kopf, Fuß, Schriften). Deshalb wird in Texten neben HTML auch { und }
 * maskiert – sonst könnte eine Eingabe wie „{{ shop }}“ als Liquid laufen.
 */

export class Html {
  constructor(readonly value: string) {}
  toString() {
    return this.value;
  }
}

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "{": "&#123;",
  "}": "&#125;",
};

export const esc = (text: string) => text.replace(/[&<>"'{}]/g, (c) => ENTITIES[c]!);

type Value = Html | string | number | null | undefined | false | Value[];

const render = (v: Value): string =>
  v === null || v === undefined || v === false
    ? ""
    : Array.isArray(v)
      ? v.map(render).join("")
      : v instanceof Html
        ? v.value
        : esc(String(v));

/** Vorlage: eingesetzte Werte werden maskiert, außer sie sind selbst Html */
export function html(strings: TemplateStringsArray, ...values: Value[]): Html {
  return new Html(
    strings.reduce((out, s, i) => out + s + (i < values.length ? render(values[i]!) : ""), ""),
  );
}

export const raw = (text: string) => new Html(text);

/* Mobil zuerst: Ziele ≥ 44 px, eine Spalte, Schrift vom Theme */
const CSS = `
.abo{max-width:40rem;margin:0 auto;padding:1rem;line-height:1.5}
.abo h1{font-size:1.6rem;margin:0 0 1rem}
.abo h2{font-size:1.2rem;margin:0 0 .5rem}
.abo .card{border:1px solid rgba(0,0,0,.15);border-radius:12px;padding:1rem;margin:0 0 1rem;background:#fff}
.abo .muted{opacity:.7;font-size:.9rem}
.abo .badge{display:inline-block;padding:.1rem .6rem;border-radius:99px;font-size:.85rem;background:#eee}
.abo .ok{background:#e3f5e1}.abo .warn{background:#fff1d6}.abo .off{background:#eee}
.abo .notice{padding:.75rem 1rem;border-radius:8px;margin:0 0 1rem;background:#e3f5e1}
.abo .error{padding:.75rem 1rem;border-radius:8px;margin:0 0 1rem;background:#fde2e1}
.abo form{margin:.5rem 0}
.abo label{display:block;margin:.75rem 0 .25rem;font-weight:600}
.abo label.choice{display:flex;gap:.6rem;align-items:center;font-weight:400;min-height:44px;margin:0}
.abo input[type=text],.abo input[type=email],.abo input[type=date],.abo select,.abo textarea{width:100%;min-height:44px;padding:.5rem .75rem;border:1px solid rgba(0,0,0,.3);border-radius:8px;font:inherit;box-sizing:border-box}
.abo input[type=radio]{width:22px;height:22px}
.abo .actions{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.75rem}
.abo button,.abo .button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:.5rem 1.1rem;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;cursor:pointer;text-decoration:none}
.abo button.primary,.abo .button.primary{background:#111;color:#fff;border-color:#111}
.abo button.danger{background:#b3261e;color:#fff;border-color:#b3261e}
.abo ul{padding-left:1.2rem;margin:.25rem 0}
@media (max-width:480px){.abo .actions>*{flex:1 1 100%}}
`;

export interface PageInput {
  title: string;
  body: Html;
  notice?: string | null;
  error?: string | null;
}

export function page({ title, body, notice, error }: PageInput): string {
  return html`<style>
      ${raw(CSS)}
    </style>
    <div class="abo">
      <h1>${title}</h1>
      ${notice ? html`<p class="notice" role="status">${notice}</p>` : null}
      ${error ? html`<p class="error" role="alert">${error}</p>` : null} ${body}
    </div>`.value;
}
