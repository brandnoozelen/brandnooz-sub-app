import type { Edition } from "@bnz-abo/core";
import { asc, eq } from "drizzle-orm";
import type { Tx } from "../client.js";
import { editions, shopSettings } from "../schema/index.js";

export type EditionRow = typeof editions.$inferSelect;

export async function listEditions(tx: Tx): Promise<EditionRow[]> {
  return tx.select().from(editions).orderBy(asc(editions.month));
}

export async function getEditionByMonth(tx: Tx, month: string): Promise<EditionRow | null> {
  const [row] = await tx.select().from(editions).where(eq(editions.month, month));
  return row ?? null;
}

/** Ausgabe anlegen oder ändern (eindeutig je Monat). */
export async function saveEdition(tx: Tx, shopId: string, e: Edition): Promise<void> {
  const values = {
    title: e.title.trim(),
    saleFrom: e.saleFrom,
    saleUntil: e.saleUntil,
    deliveryNote: e.deliveryNote.trim(),
  };
  await tx
    .insert(editions)
    .values({ shopId, month: e.month, ...values })
    .onConflictDoUpdate({ target: [editions.shopId, editions.month], set: values });
}

export async function deleteEdition(tx: Tx, month: string): Promise<void> {
  await tx.delete(editions).where(eq(editions.month, month));
}

export type ShopSettings = Omit<typeof shopSettings.$inferSelect, "shopId" | "updatedAt">;

/** Einstellungen des Shops; fehlt die Zeile, wird sie mit den Vorgaben aus dem Schema angelegt. */
export async function getShopSettings(tx: Tx, shopId: string): Promise<ShopSettings> {
  const [row] = await tx.select().from(shopSettings);
  if (row) return row;
  await tx.insert(shopSettings).values({ shopId }).onConflictDoNothing();
  const [created] = await tx.select().from(shopSettings);
  return created!;
}
