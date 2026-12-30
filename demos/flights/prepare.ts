import type { Page } from "../../src/browser/page.ts";
import { FLIGHTS_URL } from "./policy.ts";

/** Answer Google's EU cookie question once, with "Reject all". The browser profile remembers it. Not part of a timed run. */
export async function prepareFlights(page: Page): Promise<"already answered" | "rejected cookies"> {
  await page.goto(FLIGHTS_URL);
  let answered = false;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const snapshot = await page.observe();
    if (snapshot.url.includes("/sorry/")) throw new Error("Google is asking for a captcha. Stopping; a person needs to look.");
    if (snapshot.actions.some((a) => a.kind === "fill" && a.label.startsWith("Where to"))) {
      return answered ? "rejected cookies" : "already answered";
    }
    if (new URL(snapshot.url).hostname === "consent.google.com") {
      const next =
        snapshot.actions.find((a) => a.kind === "click" && a.label === "Reject all") ??
        snapshot.actions.find((a) => a.label === "Scroll to choose") ??
        snapshot.actions.find((a) => a.label === "Scroll down");
      if (next) {
        await page.act(next, snapshot).then(() => { answered ||= next.label === "Reject all"; }, () => undefined);
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Google Flights did not become ready");
}
