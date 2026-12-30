import type { Page } from "../../src/browser/page.ts";

export interface Trip { from: string; to: string; date: string }
export interface Verdict { ok: boolean; problems: string[]; prices: string[]; refused: boolean }

/**
 * Decides whether a search really worked. Deliberately shares no code with the agent's page reader:
 * route and date come from the search Google encoded in its own URL, the rest from the raw page.
 */
export async function checkFlights(page: Page, trip: Trip): Promise<Verdict> {
  const response = await page.send("Runtime.evaluate", {
    returnByValue: true,
    expression: `(() => {
      const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      return {
        url: location.href,
        ticket: [...document.querySelectorAll('[role=combobox]')].filter(shown).map((e) => e.innerText.trim()),
        refused: /something went wrong/i.test(document.body.innerText),
        rows: [...document.querySelectorAll('li')].filter(shown).map((e) => e.innerText).filter((t) => /\\d+\\s*hr/.test(t) && /€\\s?\\d/.test(t)),
      };
    })()`,
  });
  const { url, ticket, rows, refused } = response.result.value ?? { url: "", ticket: [], rows: [], refused: false };
  const problems: string[] = [];
  const parsed = new URL(url || "about:blank");
  if (!parsed.pathname.startsWith("/travel/flights/search")) problems.push("not on a results page");
  const search = Buffer.from(parsed.searchParams.get("tfs") ?? "", "base64url").toString("latin1");
  const [from, to] = [search.indexOf(trip.from), search.lastIndexOf(trip.to)];
  if (from < 0 || to < 0 || from > to) problems.push(`route is not ${trip.from} to ${trip.to}`);
  const dates = search.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  if (dates.length !== 1 || dates[0] !== trip.date) problems.push(`dates are ${dates.join(", ") || "missing"}, not ${trip.date}`);
  if (!ticket.some((t: string) => /^one way/i.test(t))) problems.push("not one-way");
  const prices = rows.map((row: string) => row.match(/€\s?[\d.,]+/)![0]);
  if (!prices.length) problems.push(refused ? "Google answered with an error instead of flights" : "no priced flights");
  return { ok: problems.length === 0, problems, prices, refused: refused && !prices.length };
}
