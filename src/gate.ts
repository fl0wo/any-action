/** What the person sees before an irreversible step. All of it is read from the page, none of it from a model. */
export interface CommitDetails {
  url: string;
  control: string;
  fields: { label: string; value: string }[];
  text: string;
  digest: string;
  /** Where the control is on the screen, to point at it. Not part of what is approved. */
  rect?: { x: number; y: number; width: number; height: number };
}

export type Approver = (details: CommitDetails) => Promise<boolean>;

export interface Policy {
  /** Hosts the agent may act on. "example.com" also covers its subdomains. */
  allowedHosts: string[];
  /** On money sites every button needs approval unless it is listed in `safeControls`. */
  money?: boolean;
  /**
   * With `path`, only on pages whose address starts with it. Exchanges often use one word, such as "Withdraw", both to
   * open a form and to send the money, so a word that is harmless on one page must not be trusted on the next.
   */
  safeControls?: (string | { label: string; path: string })[];
  /**
   * Keys to press after typing in a plain text field, for sites that need them to accept the value.
   * Off by default because Enter can submit; ignored on money sites.
   */
  keysAfterTyping?: ("Enter" | "Escape")[];
}

const COMMIT_WORDS =
  /\b(confirm|submit|withdraw|send|transfer|pay|buy|sell|place order|approve|authori[sz]e|sign|book|purchase|check ?out|delete)\b/i;

export function hostAllowed(url: string, policy: Policy): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  return policy.allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export function needsApproval(action: { kind: string; role?: string; label: string; submits?: boolean }, policy: Policy, url = ""): boolean {
  if (action.kind !== "click") return false;
  const pressable = action.submits || ["button", "link", "menuitem"].includes(action.role ?? "");
  if (!pressable) return false;
  const listed = policy.safeControls?.some((safe) => {
    const { label, path } = typeof safe === "string" ? { label: safe, path: "" } : safe;
    return label.toLowerCase() === action.label.trim().toLowerCase() && (!path || (URL.canParse(url) && new URL(url).pathname.startsWith(path)));
  }) ?? false;
  if (listed) return false;
  return COMMIT_WORDS.test(action.label) || Boolean(policy.money && (action.submits || action.role === "button"));
}
