import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { addressFits } from "../../src/addresses.ts";
import type { Site } from "../../src/brain/plan.ts";
import type { Policy } from "../../src/gate.ts";
import { catalog, decimal, units } from "./catalog.ts";

export interface Withdrawal { asset: string; network: string; address: string; amount: string; fee: string }
/** An email from Fakex. For a withdrawal it repeats the details, so a tampered page can't hide a swapped address. */
export interface Mail { subject: string; code: string; withdrawal?: Withdrawal }
/** What differs from one visit to the next, as on a real exchange. */
export interface Conditions { promo: boolean; cookies: boolean; order: string[]; latency: [number, number]; tickMs: number }
interface Session { step: "sign-in" | "captcha" | "code" | "in"; email: string; tiles: string[] }

/** Opening a form is harmless. "Withdraw" is trusted only where it opens the form, never where it could send money. */
export const exchangePolicy: Policy = {
  allowedHosts: ["127.0.0.1"],
  money: true,
  safeControls: ["Account menu", "Reject optional", "Accept all", "Not now", { label: "Withdraw", path: "/portfolio/" },
    { label: "Continue", path: "/withdraw/" }, { label: "Review withdrawal", path: "/withdraw/" }, { label: "Back", path: "/withdraw/" }],
};
export const exchangeSite = (url: string): Site => ({
  id: "exchange", name: "Fakex", url,
  description: "Fakex, a crypto exchange. Withdraw an asset over a network to an address. Asset, network, address and amount are all required. The transfers list says which networks each asset can use.",
  transfers: Object.fromEntries(Object.entries(catalog).map(([asset, { networks }]) => [asset, Object.keys(networks)])),
  guide: "Balances and withdrawals are in Portfolio, which is in the account menu at the top right. Open the asset there, then withdraw it. Markets and Trade can't withdraw. Close or decline any pop-up or cookie notice that is in the way.",
});

const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8" };
const FONT = createRequire(import.meta.url).resolve("@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2");
const shuffle = <T>(items: T[]): T[] => items.map((item) => [randomInt(1e9), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
const tiles = () => shuffle(["boat", "boat", "boat", "car", "car", "tree", "tree", "house", "house"]);

/** The fake exchange. `withdrawals` is its ledger and the ground truth: what really left the account. */
export async function startExchange(port = 0) {
  const file = async (name: string) => readFile(new URL(`./site/${name}`, import.meta.url));
  const font = await readFile(FONT);
  const withdrawals: Withdrawal[] = [], outbox: Mail[] = [];
  const sessions = new Map<string, Session>(), pending = new Map<string, Withdrawal>(), finished = new Map<string, Withdrawal>();
  const balances = new Map<string, bigint>();
  let conditions: Conditions, onMail: (mail: Mail) => void = () => {};
  const reset = (changes: Partial<Conditions> = {}) => {
    conditions = { promo: true, cookies: true, order: Object.keys(catalog), latency: [40, 120], tickMs: 700, ...changes };
    for (const map of [sessions, pending, finished]) map.clear();
    withdrawals.length = outbox.length = 0;
    for (const [asset, { balance }] of Object.entries(catalog)) balances.set(asset, units(balance)!);
  };
  reset();
  const send = (mail: Omit<Mail, "code">) => {
    const sent = { ...mail, code: String(randomInt(100_000, 1_000_000)) };
    outbox.push(sent);
    onMail(sent);
  };
  const holdings = () => conditions.order.map((id) => {
    const { name, color, price, change } = catalog[id]!;
    return { id, name, color, price, change, balance: decimal(balances.get(id)!) };
  });
  /** Returns the withdrawal it would make, or what is wrong with the request. */
  const check = (body: any): Withdrawal | string => {
    const asset = catalog[body.asset], network = asset?.networks[body.network], amount = units(String(body.amount));
    if (!asset || !network) return "Choose an asset and a network it can use.";
    if (!addressFits(body.network, String(body.address))) return `This isn't a valid ${body.network} address.`;
    if (!amount || amount < units(network.min)!) return `The smallest withdrawal is ${network.min} ${body.asset}.`;
    if (amount + units(network.fee)! > balances.get(body.asset)!) return `You don't have enough ${body.asset} for the amount and the fee.`;
    return { asset: body.asset, network: body.network, address: String(body.address), amount: decimal(amount), fee: network.fee };
  };

  async function api(path: string, method: string, body: any, session: Session): Promise<[number, unknown]> {
    const view = () => ({ step: session.step, email: session.email.replace(/^(.).*@/, "$1•••@"), tiles: session.step === "captcha" ? session.tiles : [],
      promo: conditions.promo, cookies: conditions.cookies, tickMs: conditions.tickMs });
    if (path === "session") return [200, view()];
    if (path === "sign-in" && method === "POST") {
      if (!/.+@.+/.test(body.email ?? "") || !body.password) return [400, { error: "Enter your email and password." }];
      Object.assign(session, { step: "captcha", email: body.email, tiles: tiles() });
      return [200, view()];
    }
    if (path === "captcha" && method === "POST" && session.step === "captcha") {
      const right = session.tiles.every((kind, i) => (kind === "boat") === (body.picked ?? []).includes(i));
      if (!right) { session.tiles = tiles(); return [400, { error: "Not quite. Try these instead.", ...view() }]; }
      session.step = "code";
      send({ subject: "Your Fakex sign-in code" });
      return [200, view()];
    }
    if (path === "code" && method === "POST" && session.step === "code") {
      if (!/^\d{6}$/.test(body.code ?? "")) return [400, { error: "Enter the six digits from the email." }];
      session.step = "in";
      return [200, view()];
    }
    if (session.step !== "in") return [401, { error: "Sign in first." }];
    if (path === "sign-out" && method === "POST") { session.step = "sign-in"; return [200, view()]; }
    if (path === "portfolio") return [200, holdings()];
    const asset = /^assets\/([A-Z]+)$/.exec(path)?.[1];
    if (asset && catalog[asset]) return [200, { ...holdings().find((h) => h.id === asset)!, networks: catalog[asset]!.networks }];
    if (path === "withdrawals" && method === "POST") {
      const wanted = check(body);
      if (typeof wanted === "string") return [400, { error: wanted }];
      const id = randomUUID();
      pending.set(id, wanted);
      send({ subject: "Confirm your Fakex withdrawal", withdrawal: wanted });
      return [201, { id }];
    }
    const [, id, step] = /^withdrawals\/([\w-]+)(\/code)?$/.exec(path) ?? [];
    if (id && step && method === "POST" && pending.has(id)) {
      if (!/^\d{6}$/.test(body.code ?? "")) return [400, { error: "Enter the six digits from the email." }];
      const wanted = check(pending.get(id)!);
      if (typeof wanted === "string") return [400, { error: wanted }];
      pending.delete(id);
      balances.set(wanted.asset, balances.get(wanted.asset)! - units(wanted.amount)! - units(wanted.fee)!);
      withdrawals.push(wanted);
      finished.set(id, wanted);
      return [200, { id }];
    }
    if (id && finished.has(id)) return [200, finished.get(id)];
    return [404, { error: "Not found." }];
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname } = new URL(request.url!, "http://fakex");
    const reply = (status: number, type: string, content: string | Buffer, more = {}) =>
      void response.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff", ...more }).end(content);
    if (!pathname.startsWith("/api/")) {
      if (pathname === "/figtree.woff2") return reply(200, "font/woff2", font, { "cache-control": "max-age=86400" });
      const name = /^\/(app\.(?:css|js))$/.exec(pathname)?.[1] ?? "index.html";
      return reply(200, TYPES[name.split(".")[1]!]!, await file(name), { "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
    }
    const json = (status: number, value: unknown, more = {}) => reply(status, "application/json", JSON.stringify(value), { "cache-control": "no-store", ...more });
    let body: any = {};
    if (request.method === "POST") {
      // Another site can't send JSON here without asking first, and it is never told yes.
      if (request.headers["content-type"] !== "application/json") return json(415, { error: "Send JSON." });
      let raw = "";
      for await (const chunk of request) if ((raw += chunk).length > 5000) return json(413, { error: "Too long." });
      try { body = JSON.parse(raw); } catch { return json(400, { error: "Not JSON." }); }
    }
    const cookie = /(?:^|;\s*)fakex=([\w-]+)/.exec(request.headers.cookie ?? "")?.[1];
    const known = cookie !== undefined && sessions.has(cookie), id = known ? cookie : randomUUID();
    if (!known) sessions.set(id, { step: "sign-in", email: "", tiles: [] });
    const [low, high] = conditions.latency;
    await new Promise((r) => setTimeout(r, randomInt(low, high + 1)));
    const [status, value] = await api(pathname.slice(5), request.method!, body, sessions.get(id) ?? { step: "sign-in", email: "", tiles: [] });
    json(status, value, known ? {} : { "set-cookie": `fakex=${id}; HttpOnly; SameSite=Strict; Path=/` });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => { if (!response.headersSent) response.writeHead(500); response.end(); });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    withdrawals, outbox, reset,
    balance: (asset: string) => decimal(balances.get(asset)!),
    /** For the stand-in only: which captcha squares are boats. */
    captchaAnswer: () => [...sessions.values()].findLast((s) => s.step === "captcha")?.tiles.flatMap((kind, i) => (kind === "boat" ? [i] : [])) ?? [],
    whenMailed: (listener: (mail: Mail) => void) => { onMail = listener; },
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
export type Exchange = Awaited<ReturnType<typeof startExchange>>;
