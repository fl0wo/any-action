import { afterAll, beforeAll, expect, test } from "vitest";
import { run } from "../src/agent.ts";
import type { Picker } from "../src/brain/pick.ts";
import { Connection } from "../src/browser/cdp.ts";
import { Page } from "../src/browser/page.ts";
import { localChrome } from "../src/runtime/chrome.ts";
import type { RunningBrowser } from "../src/runtime/types.ts";
import { inPage, serve } from "./helpers.ts";

let browser: RunningBrowser, connection: Connection, page: Page;
beforeAll(async () => {
  browser = await localChrome({ headless: true }).start();
  connection = await Connection.open(browser.cdpUrl);
  page = await Page.attach(connection, { allowedHosts: ["127.0.0.1"] });
}, 30_000);
afterAll(async () => { connection?.close(); await browser?.stop(); });

test("after typing a city, only its suggestions are offered, and the value is not typed again", async () => {
  const site = await serve(`<!doctype html><input role="combobox" aria-label="From" aria-controls="list"><button onclick="window.wrong=1">Explore</button><div id="list" role="listbox"></div>
    <script>const i=document.querySelector('input'),l=document.querySelector('#list');
    i.oninput=()=>{l.innerHTML='<div role="option">Venice (VCE)</div>';l.firstChild.onclick=()=>{window.picked=1;l.innerHTML=''}}</script>`);
  try {
    await page.goto(site.url);
    const offered: string[][] = [], values: number[] = [];
    const pick: Picker = async (snapshot, plan) => {
      offered.push(snapshot.actions.map((a) => `${a.kind}:${a.label}`)); values.push(plan.values.length);
      const field = snapshot.actions.find((a) => a.kind === "fill");
      const option = snapshot.actions.find((a) => a.role === "option");
      return { fills: plan.values.length && field ? [{ action: field, text: "VCE" }] : [], next: option ?? "DONE", confidence: 1, tokens: 0 };
    };
    const outcome = await run(page, { site: "", goal: "", missing: [], values: [{ name: "from", text: "VCE", expect: "" }] }, pick);
    expect(outcome.status).toBe("done");
    expect(offered[1]).toEqual(["click:Venice (VCE)"]);
    expect(values).toEqual([1, 0, 0]);
    expect(await inPage(page, "[window.picked, window.wrong ?? 0]")).toEqual([1, 0]);
  } finally { await site.stop(); }
});
