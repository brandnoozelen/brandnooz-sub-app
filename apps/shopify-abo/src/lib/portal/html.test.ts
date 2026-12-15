import { describe, expect, it } from "vitest";
import { esc, html, page } from "./html";

describe("Portal-HTML", () => {
  it("maskiert HTML und Liquid", () => {
    expect(esc(`<b>"x" & 'y'</b> {{ shop.name }} {% if %}`)).toBe(
      "&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt; &#123;&#123; shop.name &#125;&#125; &#123;% if %&#125;",
    );
  });

  it("Vorlagen maskieren Werte, verschachtelte Vorlagen bleiben", () => {
    const inner = html`<i>${"<x>"}</i>`;
    expect(html`<p>${inner}${["a", "{b}"]}${null}${false}${3}</p>`.value).toBe(
      "<p><i>&lt;x&gt;</i>a&#123;b&#125;3</p>",
    );
  });

  it("Seite mit Hinweis und Fehler, ohne Liquid-Klammern im Text", () => {
    const out = page({ title: "Abo {x}", body: html`<p>hi</p>`, notice: "ok", error: "nein" });
    expect(out).toContain("<h1>Abo &#123;x&#125;</h1>");
    expect(out).toContain('role="status">ok<');
    expect(out).toContain('role="alert">nein<');
    expect(out).not.toMatch(/\{\{|\{%/);
  });
});
