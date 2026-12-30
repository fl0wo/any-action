import { addressFits } from "../addresses.ts";
import type { Plan, Site } from "./plan.ts";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Plans a clearly worded transfer without a model. Every word must be understood: one unknown word, a missing detail or
 * an address that does not fit the network returns null, and Claude looks at the request instead. It never guesses.
 */
export function quickPlan(request: string, sites: Site[]): Plan | null {
  const sending = sites.filter((s) => s.transfers);
  if (sending.length !== 1) return null;
  const site = sending[0]!, transfers = site.transfers!;
  const head = /^\s*(?:please\s+)?(?:send|withdraw|transfer|move)\s+((?:0|[1-9]\d*)(?:\.\d+)?)\s*([a-z]{2,6})(?=\s)/i.exec(request);
  if (!head) return null;
  const [, amount, wanted] = head;
  const asset = Object.keys(transfers).find((name) => name.toLowerCase() === wanted!.toLowerCase());
  if (!asset || !(Number(amount) > 0)) return null;

  const networks = [...new Set(Object.values(transfers).flat())];
  const clauses = {
    network: new RegExp(`\\s+(?:on|over|via|using|through)\\s+(?:the\\s+)?(${networks.map(escape).join("|")})(?:\\s+(?:network|chain))?(?=[\\s.!]|$)`, "iy"),
    address: /\s+to\s+(?:address\s+)?([a-z0-9]{25,90})(?=[\s.!]|$)/iy,
    site: new RegExp(`\\s+from\\s+(?:my\\s+)?${escape(site.name ?? site.id)}(?:\\s+account)?(?=[\\s.!]|$)`, "iy"),
  };
  const found: Partial<Record<keyof typeof clauses, string>> = {};
  let at = head[0].length;
  reading: while (!/^\s*(?:please)?\s*[.!]?\s*$/i.test(request.slice(at))) {
    for (const [name, clause] of Object.entries(clauses) as [keyof typeof clauses, RegExp][]) {
      clause.lastIndex = at;
      const match = clause.exec(request);
      if (!match || name in found) continue;
      found[name] = match[1] ?? "";
      at = clause.lastIndex;
      continue reading;
    }
    return null;
  }

  const { address } = found;
  if (!address) return null;
  // The network may go unsaid only when the asset has just one. An address that fits a single network is a strong hint,
  // but the wrong network loses the money, so that is still worth asking about.
  const offered = transfers[asset]!;
  const network = found.network ? offered.find((n) => n.toLowerCase() === found.network!.toLowerCase()) : offered.length === 1 ? offered[0] : undefined;
  if (!network || !addressFits(network, address)) return null;
  return {
    site: site.id, missing: [],
    goal: `Withdraw ${amount} ${asset} on the ${network} network to ${address}`,
    values: Object.entries({ asset, network, address, amount: amount! }).map(([name, text]) => ({ name, text, expect: text })),
  };
}
