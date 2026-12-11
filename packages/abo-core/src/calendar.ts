/*
 * Abo-App (neu, nicht aus wawisys): Feiertage und Werktage für den Welpenschutz (Konzept §5, §10.6).
 * Tage als Berliner Kalendertage „JJJJ-MM-TT“. Werktage = Montag bis Freitag ohne Feiertage.
 */

export const HOLIDAY_REGIONS = {
  DE: "Bundesweit",
  "DE-BW": "Baden-Württemberg",
  "DE-BY": "Bayern",
  "DE-BE": "Berlin",
  "DE-BB": "Brandenburg",
  "DE-HB": "Bremen",
  "DE-HH": "Hamburg",
  "DE-HE": "Hessen",
  "DE-MV": "Mecklenburg-Vorpommern",
  "DE-NI": "Niedersachsen",
  "DE-NW": "Nordrhein-Westfalen",
  "DE-RP": "Rheinland-Pfalz",
  "DE-SL": "Saarland",
  "DE-SN": "Sachsen",
  "DE-ST": "Sachsen-Anhalt",
  "DE-SH": "Schleswig-Holstein",
  "DE-TH": "Thüringen",
} as const;
export type HolidayRegion = keyof typeof HOLIDAY_REGIONS;

export function isHolidayRegion(value: string): value is HolidayRegion {
  return Object.hasOwn(HOLIDAY_REGIONS, value);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** UTC-Datum → „JJJJ-MM-TT“ */
function dayString(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function parseDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
}

/** Kalendertag plus `n` Tage */
export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setUTCDate(d.getUTCDate() + n);
  return dayString(d);
}

/** Ostersonntag (gregorianisch, Gauß/Meeus) */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Buß- und Bettag: Mittwoch vor dem 23. November */
function repentanceDay(year: number): string {
  const nov22 = parseDay(`${year}-11-22`);
  const back = (nov22.getUTCDay() - 3 + 7) % 7;
  return addDays(`${year}-11-22`, -back);
}

const inRegion = (region: HolidayRegion, list: HolidayRegion[]) => list.includes(region);

/** Gesetzliche Feiertage eines Jahres: bundesweit plus die des Bundeslands */
export function holidays(year: number, region: HolidayRegion = "DE"): Map<string, string> {
  const easter = easterSunday(year);
  const list: [string, string][] = [
    [`${year}-01-01`, "Neujahr"],
    [addDays(easter, -2), "Karfreitag"],
    [addDays(easter, 1), "Ostermontag"],
    [`${year}-05-01`, "Tag der Arbeit"],
    [addDays(easter, 39), "Christi Himmelfahrt"],
    [addDays(easter, 50), "Pfingstmontag"],
    [`${year}-10-03`, "Tag der Deutschen Einheit"],
    [`${year}-12-25`, "1. Weihnachtstag"],
    [`${year}-12-26`, "2. Weihnachtstag"],
  ];
  if (inRegion(region, ["DE-BW", "DE-BY", "DE-ST"]))
    list.push([`${year}-01-06`, "Heilige Drei Könige"]);
  if (inRegion(region, ["DE-BE", "DE-MV"])) list.push([`${year}-03-08`, "Frauentag"]);
  if (inRegion(region, ["DE-BW", "DE-BY", "DE-HE", "DE-NW", "DE-RP", "DE-SL"]))
    list.push([addDays(easter, 60), "Fronleichnam"]);
  if (inRegion(region, ["DE-SL"])) list.push([`${year}-08-15`, "Mariä Himmelfahrt"]);
  if (inRegion(region, ["DE-TH"])) list.push([`${year}-09-20`, "Weltkindertag"]);
  if (
    inRegion(region, [
      "DE-BB",
      "DE-HB",
      "DE-HH",
      "DE-MV",
      "DE-NI",
      "DE-SN",
      "DE-ST",
      "DE-SH",
      "DE-TH",
    ])
  )
    list.push([`${year}-10-31`, "Reformationstag"]);
  if (inRegion(region, ["DE-BW", "DE-BY", "DE-NW", "DE-RP", "DE-SL"]))
    list.push([`${year}-11-01`, "Allerheiligen"]);
  if (inRegion(region, ["DE-SN"])) list.push([repentanceDay(year), "Buß- und Bettag"]);
  return new Map(list);
}

export function isWorkingDay(day: string, region: HolidayRegion = "DE"): boolean {
  const weekday = parseDay(day).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  return !holidays(Number(day.slice(0, 4)), region).has(day);
}

/** Der `n`-te Werktag nach `day` (der Tag selbst zählt nicht); n = 0 → `day` */
export function addWorkingDays(day: string, n: number, region: HolidayRegion = "DE"): string {
  let current = day;
  for (let found = 0; found < n;) {
    current = addDays(current, 1);
    if (isWorkingDay(current, region)) found++;
  }
  return current;
}
