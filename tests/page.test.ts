import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { Connection } from "../src/browser/cdp.ts";
import { Page, SiteNotAllowed, StalePage } from "../src/browser/page.ts";
import { localChrome } from "../src/runtime/chrome.ts";
import type { RunningBrowser } from "../src/runtime/types.ts";
import { find, inPage, serve } from "./helpers.ts";

const HTML = `<!doctype html><title>Page checks</title>
<style>body{margin:30px}#target{width:180px;height:50px}#far{position:absolute;top:3000px}</style>
<form onsubmit="return false"><p id="price">Total $10</p>
<button type="button" id="target" onclick="window.clicks=(window.clicks||0)+1">Continue</button>
<label>City <input id="field" value="Zurich"></label>
<label>Search <input id="query" role="combobox" aria-controls="suggestions"></label>
<div role="listbox" id="suggestions"><div role="option">Old suggestion</div></div>
<label><input id="toggle" type="checkbox">Refundable</label>
<select id="category" aria-label="Category"><option>All</option><option>Design</option><option disabled>Unavailable</option></select>
<input aria-label="Read only" readonly value="fixed">
<input type="password" aria-label="Password" value="never expose this">
<button type="button" disabled>Disabled</button></form>
<aside id="news">News</aside><p id="far">Offscreen text</p>`;

let browser: RunningBrowser, connection: Connection, page: Page, site: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  [browser, site] = await Promise.all([localChrome({ headless: true }).start(), serve(HTML)]);
  connection = await Connection.open(browser.cdpUrl);
  page = await Page.attach(connection, { allowedHosts: ["127.0.0.1"] });
}, 30_000);
afterAll(async () => { connection?.close(); await Promise.all([browser?.stop(), site?.stop()]); });
beforeEach(async () => { await page.goto(site.url); await page.observe(); });

test("reads controls without exposing passwords or offering unusable ones", async () => {
  const snapshot = await page.observe();
  expect(JSON.stringify(snapshot)).not.toContain("never expose this");
  expect(snapshot.actions.some((a) => a.label === "Disabled")).toBe(false);
  expect(snapshot.actions.filter((a) => a.label === "Read only").map((a) => a.kind)).toEqual(["click"]);
  expect(snapshot.actions.filter((a) => a.kind === "select").map((a) => a.optionLabel)).toEqual(["Design"]);
  expect(snapshot.text).not.toContain("Offscreen text");
});

test("a moved element is clicked where it is now", async () => {
  const snapshot = await page.observe();
  await inPage(page, "document.querySelector('#target').style.transform='translate(260px,120px)'");
  await page.act(find(snapshot, "Continue"), snapshot);
  expect(await inPage(page, "window.clicks")).toBe(1);
});

test("unrelated page changes do not waste the decision", async () => {
  const snapshot = await page.observe();
  await inPage(page, "document.querySelector('#news').textContent='Breaking news'");
  await page.act(find(snapshot, "Continue"), snapshot);
  expect(await inPage(page, "window.clicks")).toBe(1);
});

test.each([
  ["nearby price", "document.querySelector('#price').textContent='Total $100'"],
  ["renamed button", "document.querySelector('#target').textContent='Delete account'"],
  ["other form value", "document.querySelector('#field').value='London'"],
  ["checkbox", "document.querySelector('#toggle').checked=true"],
  ["disabled", "document.querySelector('#target').disabled=true"],
  ["hidden", "document.querySelector('#target').style.display='none'"],
  ["replaced", "document.querySelector('#target').outerHTML=document.querySelector('#target').outerHTML"],
  ["covered", "const c=document.createElement('div');c.style.cssText='position:fixed;inset:0;z-index:9;background:white';document.body.append(c)"],
])("refuses to click after a change: %s", async (_, change) => {
  const snapshot = await page.observe();
  await inPage(page, change);
  await expect(page.act(find(snapshot, "Continue"), snapshot)).rejects.toThrow(StalePage);
  expect(await inPage(page, "window.clicks")).toBeUndefined();
});

test("typing replaces the old value", async () => {
  const snapshot = await page.observe();
  await page.act(find(snapshot, "City", "fill"), snapshot, "Venice");
  expect(await inPage(page, "document.querySelector('#field').value")).toBe("Venice");
});

test("types into the field that ends up focused, not the one that was clicked", async () => {
  await inPage(page, `document.querySelector('#field').addEventListener('focus',()=>requestAnimationFrame(()=>{
    const e=document.createElement('input');e.id='swapped';e.value='Zurich';document.querySelector('form').append(e);e.focus()}),{once:true})`);
  const snapshot = await page.observe();
  await page.act(find(snapshot, "City", "fill"), snapshot, "Venice");
  expect(await inPage(page, "[document.querySelector('#field').value,document.querySelector('#swapped').value]")).toEqual(["Zurich", "Venice"]);
});

test("waits for new suggestions instead of reading the old ones", async () => {
  await inPage(page, `document.querySelector('#query').addEventListener('input',()=>setTimeout(()=>{
    document.querySelector('#suggestions').innerHTML='<div role=option>Venice, Italy</div>'},150))`);
  const snapshot = await page.observe();
  await page.act(find(snapshot, "Search", "fill"), snapshot, "Venice");
  const after = await page.observe();
  expect(after.actions.filter((a) => a.role === "option").map((a) => a.label)).toEqual(["Venice, Italy"]);
});

test("offers what a person can see, whatever the page claims is hidden", async () => {
  await inPage(page, "document.querySelector('form').setAttribute('aria-hidden','true')");
  expect((await page.observe()).actions.some((a) => a.label === "Search")).toBe(true);
  await inPage(page, "const c=document.createElement('div');c.style.cssText='position:fixed;inset:0;z-index:9;background:white';document.body.append(c)");
  expect((await page.observe()).actions.some((a) => a.label === "Search")).toBe(false);
});

test("after a click inside a pop-up, waits for it to close before reading", async () => {
  await inPage(page, `document.body.insertAdjacentHTML('beforeend','<div role="dialog" style="position:fixed;top:0;right:0;background:white"><button id="ok">OK</button></div>');
    document.querySelector('#ok').addEventListener('click',()=>setTimeout(()=>{
      document.querySelector('#field').value='Venice';document.querySelector('[role=dialog]').remove()},120))`);
  const snapshot = await page.observe();
  await page.act(find(snapshot, "OK"), snapshot);
  expect(find(await page.observe(), "City", "fill").value).toBe("Venice");
});

test("native dropdowns pick an offered option", async () => {
  const snapshot = await page.observe();
  await page.act(find(snapshot, "Category", "select", "Design"), snapshot);
  expect(await inPage(page, "document.querySelector('#category').value")).toBe("Design");
});

test("page scripts cannot reach the agent's code", async () => {
  await page.observe();
  expect(await inPage(page, "typeof globalThis.__aa")).toBe("undefined");
});

test("sites outside the list are refused", async () => {
  await expect(page.goto("https://example.com/")).rejects.toThrow(SiteNotAllowed);
});
