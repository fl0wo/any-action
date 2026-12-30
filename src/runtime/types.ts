/** A browser somewhere: on this Mac, in a local VM, or hosted. Adding a provider means writing one of these. */
export interface RunningBrowser {
  /** HTTP address of Chrome's DevTools endpoint, e.g. http://127.0.0.1:9222 */
  cdpUrl: string;
  /** Page where a person can watch (and take over) the browser. */
  liveViewUrl?: string;
  stop(): Promise<void>;
}

export interface Runtime {
  readonly name: string;
  start(): Promise<RunningBrowser>;
}
