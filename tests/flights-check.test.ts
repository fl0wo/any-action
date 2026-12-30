import { afterAll, beforeAll, expect, test } from "vitest";
import { checkFlights } from "../demos/flights/check.ts";
import { Connection } from "../src/browser/cdp.ts";
import { Page } from "../src/browser/page.ts";
import { localChrome } from "../src/runtime/chrome.ts";
import type { RunningBrowser } from "../src/runtime/types.ts";
import { serve } from "./helpers.ts";

const trip = { from: "VCE", to: "SFO", date: "2027-02-10" };
const tfs = Buffer.from("x2027-02-10jVCErSFO").toString("base64url");
const ticket = '<div role="combobox">One way</div>';
const flight = "<ul><li>6:55 AM British Airways 17\u00a0hr VCE-SFO \u20ac607</li></ul>";

let browser: RunningBrowser, connection: Connection, page: Page;
beforeAll(async () => {
  browser = await localChrome({ headless: true }).start();
  connection = await Connection.open(browser.cdpUrl);
  page = await Page.attach(connection, { allowedHosts: ["127.0.0.1"] });
}, 30_000);
afterAll(async () => { connection?.close(); await browser?.stop(); });

async function check(html: string, wanted = trip) {
  const site = await serve(html);
  try {
    await page.goto(`${site.url}travel/flights/search?tfs=${tfs}`);
    await page.observe();
    return await checkFlights(page, wanted);
  } finally { await site.stop(); }
}

test("accepts the right trip with a priced flight", async () => {
  expect(await check(ticket + flight)).toEqual({ ok: true, problems: [], prices: ["\u20ac607"], refused: false });
});

test("rejects a wrong route, date or ticket type", async () => {
  expect((await check(ticket + flight, { ...trip, from: "SFO", to: "VCE" })).ok).toBe(false);
  expect((await check(ticket + flight, { ...trip, date: "2027-02-11" })).ok).toBe(false);
  expect((await check('<div role="combobox">Round trip</div>' + flight)).ok).toBe(false);
});

test("tells a refusal by Google apart from results that are still loading", async () => {
  expect(await check(ticket + "<p>Oops, something went wrong.</p>")).toMatchObject({ ok: false, refused: true });
  expect(await check(ticket + "<p>Loading results</p>")).toMatchObject({ ok: false, refused: false });
});
