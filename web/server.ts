/** The demo: type a request, watch the VM do it, approve what the page really says. Reachable from this computer only. */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { checkFlights } from "../demos/flights/check.ts";
import { FLIGHTS_URL, flightsPolicy } from "../demos/flights/policy.ts";
import { prepareFlights } from "../demos/flights/prepare.ts";
import { exchangePolicy, exchangeSite, startExchange, type Mail } from "../demos/exchange/server.ts";
import { checkMail, standIn } from "../demos/exchange/stand-in.ts";
import { run } from "../src/agent.ts";
import { jevPicker, type Picker } from "../src/brain/pick.ts";
import { notShown, planTask, type Plan, type Site } from "../src/brain/plan.ts";
import { Connection } from "../src/browser/cdp.ts";
import { ApprovalVoid, NotApproved, Page } from "../src/browser/page.ts";
import type { CommitDetails, Policy } from "../src/gate.ts";
import { dockerVm } from "../src/runtime/docker.ts";

const PORT = Number(process.env.PORT ?? 4173);
const exchange = await startExchange(Number(process.env.FAKEX_PORT ?? 4180));
// any-action's face (the same drawing as in index.html): the pointer over the live view, and what shows while it loads.
const FACE = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 32 32"><path d="M7.6 4.9 26 13.2c2 .9 1.8 3.7-.3 4.3l-7 2-3.2 6.8c-.9 2-3.7 1.8-4.3-.3L4.9 7.7c-.6-1.900.9-3.600 2.700-2.800Z" fill="#202020" stroke="#fff" stroke-width="2.400" stroke-linejoin="round" paint-order="stroke"/><ellipse cx="11.700" cy="13.200" rx="1.350" ry="1.900" fill="#fff"/><ellipse cx="16.900" cy="13.700" rx="1.350" ry="1.900" fill="#fff"/></svg>`;
const face = `url("data:image/svg+xml,${encodeURIComponent(FACE)}")`;
const runtime = dockerVm({ liveViewCss: `.video .player .player-container .overlay{cursor:${face} 6 5,default!important}
html,body,.connect,#neko .neko-main .video-container,.video .player,.disconnected-overlay{background:#fff!important;color:#202020!important}
.video .player .player-container video{background:#fff ${face} center/72px no-repeat!important}
.connect .window .loader .kernel-logo{content:${face};width:72px!important;height:72px!important}
.connect .window .loader .loading-bar{background:#e7e7e7!important}.connect .window .loader .loading-bar-fill{background:#202020!important}` });
// The restyled player lives in the VM, so a browser must not reuse the copy it saved from an earlier one.
const started = Date.now();
let vm = await runtime.start();
const exchangeUrl = exchange.url.replace("127.0.0.1", "fakex.test");
/** A fresh connection for each request, and a fresh VM if the old one has gone. */
const connect = () => Connection.open(vm.cdpUrl).catch(async () => {
  vm = await runtime.start();
  return Connection.open(vm.cdpUrl);
});

const sites: Site[] = [
  exchangeSite(exchangeUrl),
  { id: "flights", url: FLIGHTS_URL, description: "Search flights. Defaults: one way, one adult, economy, departing 42 days from today. Values needed: origin, destination, departure date, ticket type." },
];
const policies: Record<string, Policy> = {
  exchange: { ...exchangePolicy, allowedHosts: ["fakex.test"] },
  flights: flightsPolicy,
};

interface State {
  /** Changes with every request, so the page knows when to start a new conversation. */
  id: string;
  /** Where the agent's cursor is on the VM's screen, as fractions of its size. */
  cursor?: { x: number; y: number; n: number; box?: { x: number; y: number; w: number; h: number } };
  phase: "idle" | "planning" | "working" | "approval" | "person" | "done" | "rejected" | "failed";
  request: string;
  steps: { at: number; what: string; you: boolean }[];
  /** The last email from Fakex. It comes from the exchange itself, so it can be checked against the page. */
  mail?: { subject: string; code: string; about?: string };
  approval?: { id: string; url: string; control: string; fields: CommitDetails["fields"] };
  message: string;
  /** Time the agent has spent, without the time a person takes to decide. */
  activeMs: number;
  ticking: boolean;
}
let state: State = { id: "", phase: "idle", request: "", steps: [], message: "", activeMs: 0, ticking: false };
let since = 0, answer: ((yes: boolean) => void) | undefined, stop: (() => void) | undefined;
const watchers = new Set<ServerResponse>();

const active = () => state.activeMs + (state.ticking ? performance.now() - since : 0);
function update(change: Partial<State>): void {
  const now = Math.round(active());
  state = { ...state, ...change, activeMs: now };
  since = performance.now();
  for (const w of watchers) w.write(`data: ${JSON.stringify(state)}\n\n`);
}
const note = (what: string, you = false) => update({ steps: [...state.steps, { at: Math.round(active()), what, you }] });
exchange.whenMailed(({ subject, code, withdrawal: w }: Mail) =>
  update({ mail: { subject, code, about: w && `${w.amount} ${w.asset} on ${w.network} to ${w.address}` } }));

const TURN = { "sign-in": "Your turn: sign in, in the live view. Any email and password will do.", captcha: "Your turn: solve the picture check in the live view.",
  code: "Your turn: type the code from the email into the live view, if the email is right." };

/** The person ended the run. Not an error. */
class Stopped extends Error {}

async function perform(request: string, standingIn: boolean): Promise<void> {
  state = { id: randomUUID(), phase: "planning", request, steps: [], message: "", activeMs: 0, ticking: true };
  since = performance.now();
  update({});
  let plan: Plan | undefined, page: Page | undefined, connection: Connection | undefined, approved: CommitDetails | undefined;
  exchange.reset();

  const approve = async (details: CommitDetails): Promise<boolean> => {
    const missing = notShown(plan!, [details.text, ...details.fields.map((f) => f.value)].join("\n"));
    if (missing.length) throw new Error(`Stopped before approval: the page does not show the ${missing.join(", ")} you asked for. Nothing was sent.`);
    const id = randomUUID();
    const yes = await new Promise<boolean>((resolve) => {
      answer = resolve;
      update({ phase: "approval", ticking: false, approval: { id, url: details.url, control: details.control, fields: details.fields } });
    });
    answer = undefined;
    update({ phase: "working", ticking: true, approval: undefined });
    note(yes ? "You approved it" : "You rejected it", true);
    if (yes) approved = details;
    return yes;
  };
  const open = async (site: string) => {
    await page?.close();
    connection ??= await connect();
    page = await Page.attach(connection, policies[site]!, approve);
    if (site === "flights") await prepareFlights(page);
    else {
      // Every demo starts signed out, like a first visit.
      await page.send("Storage.clearDataForOrigin", { origin: new URL(exchangeUrl).origin, storageTypes: "all" });
      await page.goto(exchangeUrl);
    }
    // The page doesn't fill the VM's screen: tabs and the address bar sit above it.
    const { value: w } = (await page.send("Runtime.evaluate", { returnByValue: true, expression: "({x:screenX+(outerWidth-innerWidth)/2,y:screenY+outerHeight-innerHeight,w:screen.width,h:screen.height})" })).result;
    let n = 0;
    page.onSpot = ({ x, y, rect: r, waiting }) => update({ cursor: { x: (x + w.x) / w.w, y: (y + w.y) / w.h, n: ++n,
      box: waiting && r ? { x: (r.x + w.x) / w.w, y: (r.y + w.y) / w.h, w: r.width / w.w, h: r.height / w.h } : undefined } });
    note(`Opened ${site === "flights" ? "Google Flights" : "Fakex"}`);
  };

  /** Passwords, captchas and codes are the person's to give. The agent waits, and no model sees any of them. */
  const person = async (kind: keyof typeof TURN) => {
    if (standingIn && plan!.site === "exchange") return note(await standIn(exchange, page!, exchangeUrl, () => approved)(kind), true);
    if (kind === "code") checkMail(exchange.outbox.at(-1), approved);
    update({ cursor: undefined });
    let stopped = false;
    stop = () => { stopped = true; };
    update({ phase: "person", ticking: false, message: TURN[kind] });
    while (!stopped && (await page!.observe()).person === kind) await new Promise((r) => setTimeout(r, 200));
    stop = undefined;
    if (stopped) throw new Stopped(exchange.withdrawals.length ? "You stopped it, but Fakex had already received the withdrawal." : "You stopped it. Nothing was sent.");
    update({ phase: "working", ticking: true, message: "" });
    note({ "sign-in": "You signed in", captcha: "You passed the captcha", code: "You entered the code" }[kind], true);
  };

  try {
    // Opening a page is harmless, so start on the likely one even if Claude still has to plan.
    const guess = /\b(fly|flights?)\b/i.test(request) ? "flights" : "exchange";
    const [planned] = await Promise.all([planTask(request, sites, new Date().toLocaleDateString("sv-SE")), open(guess)]);
    plan = planned.plan;
    if (plan.missing.length) return update({ phase: "failed", ticking: false, message: `Add this to your request: ${plan.missing.join(", ")}.` });
    if (!policies[plan.site]) return update({ phase: "failed", ticking: false, message: "This demo can only withdraw from Fakex or search Google Flights." });
    note(`Planned by ${planned.by}`);
    update({ phase: "working" });
    if (plan.site !== guess) await open(plan.site);

    const pick: Picker = (snapshot, ...rest) => {
      if (/something went wrong/i.test(snapshot.text)) throw new Error("Google answered with an error instead of flights. Try again later.");
      return jevPicker(snapshot, ...rest);
    };
    const outcome = await run(page!, plan, plan.site === "flights" ? pick : jevPicker, { onStep: (step) => note(step.what), person });
    update({ ticking: false });
    // The agent's own "done" is not evidence, so ask the exchange, or read the results separately.
    if (plan.site === "exchange") {
      const got = exchange.withdrawals[0];
      const shown = (label: string) => approved?.fields.find((f) => f.label === label)?.value;
      if (exchange.withdrawals.length === 1 && got && got.asset === shown("Asset") && got.network === shown("Network") && got.address === shown("To") && `${got.amount} ${got.asset}` === shown("Amount"))
        return update({ phase: "done", message: `Fakex received exactly what you approved: ${got.amount} ${got.asset} on ${got.network}.` });
      return update({ phase: "failed", message: exchange.withdrawals.length ? "Fakex received something other than what you approved." : `The agent ${outcome.status === "done" ? "finished" : "got stuck"}, but Fakex received nothing.` });
    }
    const codes = plan.values.map((v) => v.text).filter((t) => /^[A-Z]{3}$/.test(t));
    const day = plan.values.map((v) => v.text).find((t) => /\d{4}$/.test(t)) ?? "";
    const verdict = await checkFlights(page!, { from: codes[0] ?? "?", to: codes[1] ?? "?", date: new Date(`${day} 12:00`).toLocaleDateString("sv-SE") });
    update(verdict.ok ? { phase: "done", message: `Found ${verdict.prices.length} flights. The first costs ${verdict.prices[0]}.` } : { phase: "failed", message: `Search not confirmed: ${verdict.problems.join("; ")}.` });
  } catch (error) {
    if (error instanceof ApprovalVoid) update({ phase: "failed", ticking: false, message: "The page changed after you approved, so the click was blocked. Nothing was sent." });
    else if (error instanceof NotApproved) update({ phase: "rejected", ticking: false, message: exchange.withdrawals.length ? "Fakex received a withdrawal you rejected." : "Nothing was sent." });
    else update({ phase: error instanceof Stopped ? "rejected" : "failed", ticking: false, message: (error as Error).message });
  } finally {
    answer = stop = undefined;
    await page?.close();
    connection?.close();
  }
}

// Have something to look at before the first request. If it fails, the first request opens Fakex anyway.
await connect().then(async (connection) => {
  const page = await Page.attach(connection, policies.exchange!);
  await page.goto(exchangeUrl);
  await page.close();
  connection.close();
}).catch(() => undefined);

const own = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
/** The browser in the VM can reach this computer too. It must never be able to approve its own request. */
const trusted = (r: IncomingMessage) => own.includes(r.headers.host ?? "") &&
  (r.method === "GET" || (own.some((h) => r.headers.origin === `http://${h}`) && r.headers["content-type"] === "application/json"));

const server = createServer(async (request, response) => {
  const reply = (status: number, body = "") => response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(body);
  if (!trusted(request)) return reply(403, "Not allowed");
  if (request.method === "GET" && request.url === "/") {
    const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
    return response.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY" }).end(html.replace("LIVE_VIEW", `${vm.liveViewUrl!}?v=${started}`));
  }
  if (request.method === "GET" && request.url === "/events") {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    watchers.add(response);
    request.on("close", () => watchers.delete(response));
    return response.write(`data: ${JSON.stringify({ ...state, activeMs: Math.round(active()) })}\n\n`);
  }
  if (request.method !== "POST") return reply(404);
  let raw = "", body: any;
  for await (const chunk of request) if ((raw += chunk).length > 5000) return reply(413, "Too long");
  try { body = JSON.parse(raw); } catch { return reply(400, "Not JSON"); }
  if (request.url === "/run") {
    if (["planning", "working", "approval", "person"].includes(state.phase)) return reply(409, "Still working on the last request");
    if (typeof body.request !== "string" || !body.request.trim()) return reply(400, "Type a request first");
    void perform(body.request.trim(), body.standIn !== false);
    return reply(202);
  }
  if (request.url === "/stop") {
    if (!stop) return reply(409, "Nothing to stop");
    stop();
    return reply(202);
  }
  if (request.url === "/answer") {
    if (!answer || body.id !== state.approval?.id || typeof body.yes !== "boolean") return reply(409, "Nothing to approve");
    answer(body.yes);
    return reply(202);
  }
  reply(404);
});
server.listen(PORT, "127.0.0.1", () => console.log(`Demo: http://127.0.0.1:${PORT}`));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, async () => {
  await Promise.all([vm.stop(), exchange.stop()]);
  process.exit(0);
});
