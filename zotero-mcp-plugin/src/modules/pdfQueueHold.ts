/**
 * What the browser extension last said is holding the PDF queue.
 *
 * The queue's limits live in the extension: the pace, the daily cap, the
 * pause after publishers refuse downloads, and the wait for a library-proxy
 * sign-in. Only it knows why nothing is being fetched, so it reports the
 * hold to POST /connector/pdfQueue/hold when it changes and every few
 * minutes while it lasts. pdf_queue_status passes that on, so an agent can
 * tell the user what they have to do.
 *
 * Kept in memory only. After Zotero restarts, the extension's next report
 * fills it in again.
 */

export type PdfQueueHoldReason = "signIn" | "paused" | "dailyLimit" | "off";

export interface PdfQueueHold {
  reason: PdfQueueHoldReason;
  /** When the hold began (ms since the epoch), where the extension knows */
  since?: number;
  /**
   * For paused and dailyLimit: when fetching starts again. For signIn: when
   * one article is next tried regardless; the hold itself lasts until the
   * user has signed in.
   */
  until?: number;
  /** For dailyLimit: the day's cap */
  max?: number;
}

/** The extension repeats its report every 5 minutes while a hold lasts */
export const HOLD_STALE_MS = 15 * 60 * 1000;

const REASONS: PdfQueueHoldReason[] = ["signIn", "paused", "dailyLimit", "off"];

let last: { hold: PdfQueueHold; reportedAt: number } | null = null;

export class InvalidHoldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidHoldError";
  }
}

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Check a hold as the extension sent it. Only an enumerated reason and
 * numbers are kept, so nothing a caller sends reaches an agent as free text.
 *
 * @returns The hold, or null for "nothing is holding the queue"
 */
export function parseHold(raw: unknown): PdfQueueHold | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new InvalidHoldError("hold must be an object or null");
  }
  const data = raw as Record<string, unknown>;
  if (!REASONS.includes(data.reason as PdfQueueHoldReason)) {
    throw new InvalidHoldError(`reason must be one of: ${REASONS.join(", ")}`);
  }
  const hold: PdfQueueHold = { reason: data.reason as PdfQueueHoldReason };
  if (isTime(data.since)) hold.since = data.since;
  if (isTime(data.until)) hold.until = data.until;
  if (isTime(data.max)) hold.max = Math.floor(data.max);
  return hold;
}

/** Record the extension's report. Throws InvalidHoldError for a bad one. */
export function reportHold(
  raw: unknown,
  now: number = Date.now(),
): PdfQueueHold | null {
  const hold = parseHold(raw);
  last = hold ? { hold, reportedAt: now } : null;
  return hold;
}

/**
 * Forget the hold. Called when the extension takes an entry to fetch, which
 * it only does when nothing is holding the queue; if the hold goes on (the
 * article was a try during a wait for a sign-in), its next report says so.
 */
export function clearHold(): void {
  last = null;
}

const iso = (time: number | undefined) =>
  time === undefined ? undefined : new Date(time).toISOString();

/**
 * The hold as pdf_queue_status reports it, or null if none is known.
 *
 * `action` says what the user has to do, in words an agent can pass on.
 * `stale` means the extension has stopped repeating its report, which
 * usually means the browser has been closed since.
 */
export function describeHold(
  now: number = Date.now(),
): Record<string, any> | null {
  if (!last) return null;
  const { hold, reportedAt } = last;
  // Said once and not repeated, since nothing runs while fetching is off
  const stale = hold.reason !== "off" && now - reportedAt > HOLD_STALE_MS;
  // A pause or a day's limit that has run out, with no word since
  if (
    (hold.reason === "paused" || hold.reason === "dailyLimit") &&
    hold.until !== undefined &&
    now >= hold.until
  ) {
    return null;
  }

  let summary: string;
  let action: string;
  if (hold.reason === "signIn") {
    summary =
      "The queue is waiting for the user to sign in to their library proxy. " +
      "Nothing is fetched until they have.";
    action =
      "Tell the user. Only they can sign in, on the library's own page: " +
      'the browser extension has "Sign In to Library Proxy" in its toolbar ' +
      "button's menu, on the card it shows on article pages, and in its " +
      "Proxies settings. The queue starts again by itself once they are " +
      "signed in. Queued items stay queued; requesting them again does not help.";
  } else if (hold.reason === "paused") {
    summary =
      "Fetching is paused because publishers refused several downloads in a row" +
      (hold.until ? `. It starts again at ${iso(hold.until)}.` : ".");
    action =
      "Nothing to do but wait. The pause protects the user's library access, " +
      "so do not look for a way around it.";
  } else if (hold.reason === "dailyLimit") {
    summary =
      (hold.max
        ? `Today's limit of ${hold.max} PDFs is reached`
        : "Today's limit of PDFs is reached") +
      (hold.until ? `. Fetching starts again at ${iso(hold.until)}.` : ".");
    action =
      "Nothing to do but wait. The user can change the limit in the browser " +
      "extension's Proxies settings.";
  } else {
    summary =
      "Fetching PDFs through the library proxy is turned off in the browser " +
      "extension's settings.";
    action =
      "Tell the user. They can turn it on again in the browser extension's settings.";
  }
  if (stale) {
    const minutes = Math.round((now - reportedAt) / 60000);
    summary +=
      ` The browser extension last reported this ${minutes} minutes ago, ` +
      "so the browser may have been closed since. Nothing is fetched while it is closed.";
  }

  const described: Record<string, any> = { reason: hold.reason };
  if (hold.since !== undefined) described.since = iso(hold.since);
  if (hold.until !== undefined) {
    // Not the end of a wait for a sign-in, so it gets a name of its own
    if (hold.reason === "signIn") described.nextTry = iso(hold.until);
    else described.until = iso(hold.until);
  }
  if (hold.max !== undefined) described.max = hold.max;
  described.reportedAt = iso(reportedAt);
  described.stale = stale;
  described.summary = summary;
  described.action = action;
  return described;
}
