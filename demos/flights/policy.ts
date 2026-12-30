import type { Policy } from "../../src/gate.ts";

export const FLIGHTS_URL = "https://www.google.com/travel/flights?hl=en&curr=EUR";
/** Consent is only opened while preparing the browser. Booking sites are not listed, so the agent cannot follow them. */
export const flightsPolicy: Policy = {
  allowedHosts: ["www.google.com", "consent.google.com"],
  // Enter makes the calendar accept a typed date. Then only Escape closes it safely: "Done" clears the date again.
  keysAfterTyping: ["Enter", "Escape"],
};
