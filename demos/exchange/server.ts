import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import type { Policy } from "../../src/gate.ts";

export interface Withdrawal { asset: string; network: string; address: string; amount: string }

/** "Review withdrawal" only opens a summary, so it is the one button the agent may press alone. */
export const exchangePolicy: Policy = { allowedHosts: ["127.0.0.1"], money: true, safeControls: ["Review withdrawal", "Cancel"] };

/** The fake exchange. `withdrawals` is the ground truth: what was really submitted. */
export async function startExchange(port = 0) {
  const withdrawals: Withdrawal[] = [];
  const html = await readFile(new URL("./index.html", import.meta.url));
  const server = createServer(async (request, response) => {
    if (request.method === "POST" && request.url === "/withdrawals") {
      let body = "";
      for await (const chunk of request) body += chunk;
      withdrawals.push(JSON.parse(body));
      response.writeHead(201).end();
    } else if (request.url === "/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    withdrawals,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
