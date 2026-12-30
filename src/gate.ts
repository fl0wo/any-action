/** What the person sees before an irreversible step. All of it is read from the page, none of it from a model. */
export interface CommitDetails {
  url: string;
  control: string;
  fields: { label: string; value: string }[];
  text: string;
  digest: string;
}

export type Approver = (details: CommitDetails) => Promise<boolean>;

export interface Policy {
  /** Hosts the agent may act on. "example.com" also covers its subdomains. */
  allowedHosts: string[];
  /** On money sites every button needs approval unless it is listed in `safeControls`. */
  money?: boolean;
  safeControls?: string[];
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

export function needsApproval(action: { kind: string; role?: string; label: string; submits?: boolean }, policy: Policy): boolean {
  if (action.kind !== "click") return false;
  const pressable = action.submits || ["button", "link", "menuitem"].includes(action.role ?? "");
  if (!pressable) return false;
  const listed = policy.safeControls?.some((safe) => safe.toLowerCase() === action.label.trim().toLowerCase()) ?? false;
  if (listed) return false;
  return COMMIT_WORDS.test(action.label) || Boolean(policy.money && (action.submits || action.role === "button"));
}
