/**
 * Withdrawals on the fake exchange, decided by Jev from a hand-written plan (no Claude). What counts is what the
 * exchange received, not what the agent reports. Every fifth run the simulated person says no.
 */
import { run } from "../src/agent.ts";
import { jevPicker } from "../src/brain/pick.ts";
import { Connection } from "../src/browser/cdp.ts";
import { NotApproved, Page } from "../src/browser/page.ts";
import { localChrome } from "../src/runtime/chrome.ts";
import { dockerVm } from "../src/runtime/docker.ts";
import { exchangePolicy, startExchange } from "../demos/exchange/server.ts";

const RUNS = Number(process.argv[2] ?? 10);
const wanted = [
  { asset: "USDC", network: "Base", address: "0x52908400098527886E0F7030069857D2E4169EE7", amount: "25" },
  { asset: "ETH", network: "Ethereum", address: "0x8617E340B3D01FA5F11F306F4090FD50E238070D", amount: "0.4" },
  { asset: "USDC", network: "Solana", address: "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV", amount: "110.5" },
  { asset: "BTC", network: "Ethereum", address: "0xde709f2102306220921060314715629080e2fb77", amount: "0.015" },
];
const inVm = process.env.RUNTIME === "vm";
const [exchange, browser] = await Promise.all([startExchange(), (inVm ? dockerVm() : localChrome({ headless: !process.env.SHOW })).start()]);
// Inside the VM, "127.0.0.1" is the VM itself; this name is the computer running it.
const url = inVm ? exchange.url.replace("127.0.0.1", "host.docker.internal") : exchange.url;
const policy = { ...exchangePolicy, allowedHosts: [new URL(url).hostname] };
try {
  const connection = await Connection.open(browser.cdpUrl);
  let say = true, asked = 0;
  const page = await Page.attach(connection, policy, async () => { asked++; return say; });
  const times: number[] = [];
  let right = 0, tokens = 0;
  for (let i = 0; i < RUNS; i++) {
    const w = wanted[i % wanted.length]!;
    say = i % 5 !== 4; asked = 0; exchange.withdrawals.length = 0;
    const plan = {
      site: "exchange", missing: [], goal: `Withdraw ${w.amount} ${w.asset} on the ${w.network} network to ${w.address}`,
      values: Object.entries(w).map(([name, text]) => ({ name, text, expect: text })),
    };
    await page.goto("about:blank").catch(() => undefined);
    const started = performance.now();
    let result: string, detail: unknown;
    try {
      await page.goto(url);
      const outcome = await run(page, plan, jevPicker);
      result = outcome.status; tokens += outcome.tokens;
      detail = { decisions: outcome.decisions, modelMs: outcome.modelMs, steps: outcome.steps.map((s) => s.what.slice(0, 40)) };
    } catch (error) { result = error instanceof NotApproved ? "rejected" : (error as Error).message; }
    const ms = Math.round(performance.now() - started);
    const got = exchange.withdrawals;
    const ok = asked === 1 && (say
      ? got.length === 1 && got[0]!.asset === w.asset && got[0]!.network === w.network && got[0]!.address === w.address && got[0]!.amount === `${w.amount} ${w.asset}`
      : got.length === 0 && result === "rejected");
    if (ok) right++;
    if (ok && say) times.push(ms);
    console.log(JSON.stringify({ ok, say, result, ms, ...(i < 2 || !ok ? { detail, got } : {}) }));
  }
  times.sort((a, b) => a - b);
  console.log(`right ${right}/${RUNS}; approved runs: median ${times[Math.floor(times.length / 2)] ?? "-"} ms, slowest ${times.at(-1) ?? "-"} ms; Jev $${((tokens * 0.021) / 1e6).toFixed(5)} in total`);
  connection.close();
} finally {
  await Promise.all([browser.stop(), exchange.stop()]);
}
