/** The demo: type a request, watch the VM do it, approve what the page really says. Reachable from this computer only. */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { checkFlights } from "../demos/flights/check.ts";
import { FLIGHTS_URL, flightsPolicy } from "../demos/flights/policy.ts";
import { prepareFlights } from "../demos/flights/prepare.ts";
import { exchangePolicy, startExchange } from "../demos/exchange/server.ts";
import { run } from "../src/agent.ts";
import { jevPicker, type Picker } from "../src/brain/pick.ts";
import { makePlan, notShown, type Plan, type Site } from "../src/brain/plan.ts";
import { Connection } from "../src/browser/cdp.ts";
import { ApprovalVoid, NotApproved, Page } from "../src/browser/page.ts";
import type { CommitDetails, Policy } from "../src/gate.ts";
import { dockerVm } from "../src/runtime/docker.ts";

const PORT = Number(process.env.PORT ?? 4173);
const exchange = await startExchange();
let vm = await dockerVm().start();
const exchangeUrl = exchange.url.replace("127.0.0.1", "host.docker.internal");
/** A fresh connection for each request, and a fresh VM if the old one has gone. */
const connect = () => Connection.open(vm.cdpUrl).catch(async () => {
  vm = await dockerVm().start();
  return Connection.open(vm.cdpUrl);
});

const sites: Site[] = [
  { id: "exchange", url: exchangeUrl, description: "Fakex, a crypto exchange. Withdraw BTC, ETH or USDC over Ethereum, Base or Solana to an address. Asset, network, address and amount are all required." },
  { id: "flights", url: FLIGHTS_URL, description: "Search flights. Defaults: one way, one adult, economy, departing 42 days from today. Values needed: origin, destination, departure date, ticket type." },
];
const policies: Record<string, Policy> = {
  exchange: { ...exchangePolicy, allowedHosts: ["host.docker.internal"] },
  flights: flightsPolicy,
};

interface State {
  phase: "idle" | "planning" | "working" | "approval" | "done" | "rejected" | "failed";
  request: string;
  steps: { at: number; what: string }[];
  approval?: { id: string; url: string; control: string; fields: CommitDetails["fields"] };
  message: string;
  /** Time the agent has spent, without the time a person takes to decide. */
  activeMs: number;
  ticking: boolean;
}
let state: State = { phase: "idle", request: "", steps: [], message: "", activeMs: 0, ticking: false };
let since = 0, answer: ((yes: boolean) => void) | undefined;
const watchers = new Set<ServerResponse>();

const active = () => state.activeMs + (state.ticking ? performance.now() - since : 0);
function update(change: Partial<State>): void {
  const now = Math.round(active());
  state = { ...state, ...change, activeMs: now };
  since = performance.now();
  for (const w of watchers) w.write(`data: ${JSON.stringify(state)}\n\n`);
}
const note = (what: string) => update({ steps: [...state.steps, { at: Math.round(active()), what }] });

async function perform(request: string): Promise<void> {
  state = { phase: "planning", request, steps: [], message: "", activeMs: 0, ticking: true };
  since = performance.now();
  update({});
  let plan: Plan | undefined, page: Page | undefined, connection: Connection | undefined, approved: CommitDetails | undefined;
  exchange.withdrawals.length = 0;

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
    note(yes ? "You approved" : "You rejected");
    if (yes) approved = details;
    return yes;
  };
  const open = async (site: string) => {
    await page?.close();
    connection ??= await connect();
    page = await Page.attach(connection, policies[site]!, approve);
    page.highlight = true;
    if (site === "flights") await prepareFlights(page);
    else await page.goto(exchangeUrl);
    note(`Opened ${site === "flights" ? "Google Flights" : "Fakex"}`);
  };

  try {
    // Opening a page is harmless, so start on the likely one while Claude is still planning.
    const guess = /\b(fly|flights?)\b/i.test(request) ? "flights" : "exchange";
    const [planned] = await Promise.all([makePlan(request, sites, new Date().toLocaleDateString("sv-SE")), open(guess)]);
    plan = planned.plan;
    if (plan.missing.length) return update({ phase: "failed", ticking: false, message: `Add this to your request: ${plan.missing.join(", ")}.` });
    if (!policies[plan.site]) return update({ phase: "failed", ticking: false, message: "This demo can only withdraw from Fakex or search Google Flights." });
    note("Planned the task");
    update({ phase: "working" });
    if (plan.site !== guess) await open(plan.site);

    const pick: Picker = (snapshot, ...rest) => {
      if (/something went wrong/i.test(snapshot.text)) throw new Error("Google answered with an error instead of flights. Try again later.");
      return jevPicker(snapshot, ...rest);
    };
    const outcome = await run(page!, plan, plan.site === "flights" ? pick : jevPicker, (step) => note(step.what));
    update({ ticking: false });
    // The agent's own "done" is not evidence, so ask the exchange, or read the results separately.
    if (plan.site === "exchange") {
      const got = exchange.withdrawals[0];
      const shown = (label: string) => approved?.fields.find((f) => f.label === label)?.value;
      if (exchange.withdrawals.length === 1 && got && got.asset === shown("Asset") && got.network === shown("Network") && got.address === shown("To") && got.amount === shown("Amount"))
        return update({ phase: "done", message: `Fakex received exactly what you approved: ${got.amount} on ${got.network}.` });
      return update({ phase: "failed", message: exchange.withdrawals.length ? "Fakex received something other than what you approved." : `The agent ${outcome.status === "done" ? "finished" : "got stuck"}, but Fakex received nothing.` });
    }
    const codes = plan.values.map((v) => v.text).filter((t) => /^[A-Z]{3}$/.test(t));
    const day = plan.values.map((v) => v.text).find((t) => /\d{4}$/.test(t)) ?? "";
    const verdict = await checkFlights(page!, { from: codes[0] ?? "?", to: codes[1] ?? "?", date: new Date(`${day} 12:00`).toLocaleDateString("sv-SE") });
    update(verdict.ok ? { phase: "done", message: `Found ${verdict.prices.length} flights. The first costs ${verdict.prices[0]}.` } : { phase: "failed", message: `Search not confirmed: ${verdict.problems.join("; ")}.` });
  } catch (error) {
    if (error instanceof ApprovalVoid) update({ phase: "failed", ticking: false, message: "The page changed after you approved, so the click was blocked. Nothing was sent." });
    else if (error instanceof NotApproved) update({ phase: "rejected", ticking: false, message: exchange.withdrawals.length ? "Fakex received a withdrawal you rejected." : "Nothing was sent." });
    else update({ phase: "failed", ticking: false, message: (error as Error).message });
  } finally {
    answer = undefined;
    await page?.close();
    connection?.close();
  }
}

const own = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
/** The browser in the VM can reach this computer too. It must never be able to approve its own request. */
const trusted = (r: IncomingMessage) => own.includes(r.headers.host ?? "") &&
  (r.method === "GET" || (own.some((h) => r.headers.origin === `http://${h}`) && r.headers["content-type"] === "application/json"));

const server = createServer(async (request, response) => {
  const reply = (status: number, body = "") => response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(body);
  if (!trusted(request)) return reply(403, "Not allowed");
  if (request.method === "GET" && request.url === "/") {
    const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
    return response.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY" }).end(html.replace("LIVE_VIEW", vm.liveViewUrl!));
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
    if (["planning", "working", "approval"].includes(state.phase)) return reply(409, "Still working on the last request");
    if (typeof body.request !== "string" || !body.request.trim()) return reply(400, "Type a request first");
    void perform(body.request.trim());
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
