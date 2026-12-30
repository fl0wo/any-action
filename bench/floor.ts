/**
 * The speed floor: the Flights search with every step scripted and no model. It shows how much of a run is the
 * website and the browser, so we know what is left for the agent to spend.
 */
import { Connection } from "../src/browser/cdp.ts";
import { Page, StalePage, type Action } from "../src/browser/page.ts";
import { localChrome } from "../src/runtime/chrome.ts";
import { checkFlights, type Trip } from "../demos/flights/check.ts";
import { FLIGHTS_URL, flightsPolicy } from "../demos/flights/policy.ts";
import { prepareFlights } from "../demos/flights/prepare.ts";

const RUNS = Number(process.argv[2] ?? 6);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const trips: Trip[] = [["VCE", "SFO"], ["ZRH", "LHR"], ["MXP", "JFK"], ["FCO", "BCN"]].map(([from, to], i) => ({ from: from!, to: to!, date: day(42 + i * 5) }));

async function step(page: Page, match: (a: Action) => boolean, text?: string, when: (all: Action[]) => boolean = () => true): Promise<void> {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const snapshot = await page.observe();
    const action = when(snapshot.actions) ? snapshot.actions.find(match) : undefined;
    if (action) {
      try { return await page.act(action, snapshot, text); } catch (error) { if (!(error instanceof StalePage)) throw error; }
    }
    await pause(8);
  }
  throw new Error(`step not possible: ${match}`);
}

/** With TRACE=1, print the form after each step. */
async function trace(page: Page, name: string): Promise<void> {
  if (!process.env.TRACE) return;
  const { result } = await page.send("Runtime.evaluate", { returnByValue: true, expression: `JSON.stringify({ active: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName, inputs: [...document.querySelectorAll('input')].filter((e) => e.getBoundingClientRect().width).map((e) => (e.getAttribute('aria-label') || '?').slice(0, 24) + '=' + e.value) })` });
  console.log("   ", name.padEnd(12), result.value.slice(0, 330));
}

const browser = await localChrome({ profileDir: new URL("../.runtime/chrome-profile", import.meta.url).pathname }).start();
try {
  const connection = await Connection.open(browser.cdpUrl);
  const page = await Page.attach(connection, flightsPolicy);
  console.log("cookie question:", await prepareFlights(page));
  const totals: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const trip = trips[run % trips.length]!;
    const typedDate = new Date(`${trip.date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
    await page.send("Page.navigate", { url: "about:blank" });
    await pause(300);
    const started = performance.now(), calls = connection.calls;
    const at = () => Math.round(performance.now() - started);
    const marks: Record<string, number> = {};
    let verdict = { ok: false, problems: ["did not finish"], prices: [] as string[], refused: false };
    try {
      await page.goto(FLIGHTS_URL);
      await step(page, (a) => a.kind === "click" && a.label.startsWith("Change ticket type"));
      marks.usable = at();
      await step(page, (a) => a.role === "option" && a.label.startsWith("One way"));
      await step(page, (a) => a.kind === "fill" && a.label.startsWith("Where from"), trip.from);
      await step(page, (a) => a.role === "option" && a.label.includes(trip.from));
      await trace(page, "origin");
      await step(page, (a) => a.kind === "fill" && a.label.startsWith("Where to"), trip.to);
      await step(page, (a) => a.role === "option" && a.label.includes(trip.to));
      await trace(page, "dest");
      await step(page, (a) => a.kind === "fill" && a.label === "Departure", typedDate);
      await trace(page, "date");
      await step(page, (a) => a.kind === "click" && a.role === "button" && a.label === "Search", undefined,
        (all) => all.some((a) => a.label === "Departure" && a.value));
      marks.formReady = at();
      await trace(page, "search");
      marks.searched = at();
      while (at() < 6000 && !(verdict = await checkFlights(page, trip)).ok && !verdict.refused) await pause(25);
    } catch (error) {
      verdict.problems = [(error as Error).message.slice(0, 160)];
    }
    marks.verified = at();
    if (verdict.ok) {
      // The checker must also be able to say no: same page, wrong route and wrong date.
      const wrong = await Promise.all([
        checkFlights(page, { ...trip, from: trip.to, to: trip.from }),
        checkFlights(page, { ...trip, date: day(300) }),
      ]);
      if (wrong.some((v) => v.ok)) throw new Error("The checker accepted a wrong trip");
    }
    if (verdict.ok) totals.push(marks.verified);
    console.log(JSON.stringify({ trip: `${trip.from}-${trip.to} ${trip.date}`, ok: verdict.ok, ...marks, browserCalls: connection.calls - calls, prices: verdict.prices.slice(0, 3), ...(verdict.ok ? {} : { problems: verdict.problems }) }));
    if (verdict.refused) {
      console.log(`Stopped after run ${run + 1} of ${RUNS}: Google refused the search. Do not retry in a loop.`);
      break;
    }
  }
  totals.sort((a, b) => a - b);
  console.log(`verified ${totals.length}/${RUNS}; median ${totals[Math.floor(totals.length / 2)] ?? "-"} ms; slowest ${totals.at(-1) ?? "-"} ms`);
  connection.close();
} finally {
  await browser.stop();
}
