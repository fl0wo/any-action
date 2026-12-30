import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Action, Page, Snapshot } from "../src/browser/page.ts";

export async function serve(html: string) {
  const server = createServer((_, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

export function find(snapshot: Snapshot, label: string, kind: Action["kind"] = "click", optionLabel?: string): Action {
  const found = snapshot.actions.find((a) => a.label === label && a.kind === kind && (!optionLabel || a.optionLabel === optionLabel));
  if (!found) throw new Error(`No ${kind} "${label}" among: ${snapshot.actions.map((a) => `${a.kind}:${a.label}`).join(" | ")}`);
  return found;
}

/** Runs in the page's own world, the way a site's scripts would. */
export async function inPage(page: Page, expression: string): Promise<any> {
  const response = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description);
  return response.result.value;
}
