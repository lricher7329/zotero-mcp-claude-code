/**
 * PDF queue: items that need a full-text PDF fetched by the browser.
 *
 * Zotero itself has no institutional proxy session, so it can't download
 * paywalled PDFs. The browser connector does. This queue is the hand-off:
 * an agent (or the user) asks for an item's PDF, the connector polls the
 * queue, downloads the PDF through the library proxy, and posts it back.
 *
 * The queue logic is a plain class with an injected store and clock so it
 * can be unit-tested in Node without Zotero globals.
 */

export type PdfQueueStatus = "queued" | "fetching" | "done" | "failed";

export interface PdfQueueEntry {
  itemKey: string;
  title: string;
  doi: string | null;
  pmid: string | null;
  url: string | null;
  status: PdfQueueStatus;
  attempts: number;
  lastError: string | null;
  requestedAt: string;
  updatedAt: string;
  /** Asked for by a person from the browser: fetched before agent requests. */
  priority?: boolean;
}

/**
 * The order entries are fetched in: a person's requests first, then fewer
 * attempts, then the oldest, so one item that keeps failing doesn't hold up
 * items that haven't been tried yet.
 */
function fetchOrder(a: PdfQueueEntry, b: PdfQueueEntry): number {
  return (
    Number(!!b.priority) - Number(!!a.priority) ||
    a.attempts - b.attempts ||
    a.requestedAt.localeCompare(b.requestedAt)
  );
}

export interface PdfQueueCandidate {
  itemKey: string;
  title: string;
  doi: string | null;
  pmid: string | null;
  url: string | null;
}

export interface PdfQueueStore {
  load(): Promise<PdfQueueEntry[]>;
  save(entries: PdfQueueEntry[]): Promise<void>;
}

export type EnqueueOutcome = "queued" | "already_queued" | "requeued";

/** A connector gets this many tries before an entry is marked failed. */
export const MAX_ATTEMPTS = 3;
/** A claimed entry the connector never reported on goes back to queued. */
export const CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
/** Finished entries are kept this long so status calls can report them. */
export const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
/** Upper bound on entries waiting, so a runaway caller can't flood it. */
export const MAX_PENDING = 500;

export class PdfQueueFullError extends Error {
  constructor() {
    super(
      `The PDF queue already holds ${MAX_PENDING} pending items. Wait for it to drain before adding more.`,
    );
    this.name = "PdfQueueFullError";
  }
}

export class PdfQueue {
  private entries: PdfQueueEntry[] | null = null;

  constructor(
    private store: PdfQueueStore,
    private now: () => number = () => Date.now(),
  ) {}

  private async all(): Promise<PdfQueueEntry[]> {
    if (!this.entries) {
      this.entries = await this.store.load();
    }
    return this.entries;
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }

  /** Release stale claims and drop old finished entries. */
  private tidy(entries: PdfQueueEntry[]): PdfQueueEntry[] {
    const now = this.now();
    const kept: PdfQueueEntry[] = [];
    for (const e of entries) {
      const age = now - Date.parse(e.updatedAt);
      if (
        (e.status === "done" || e.status === "failed") &&
        age > RETENTION_MS
      ) {
        continue;
      }
      if (e.status === "fetching" && age > CLAIM_TIMEOUT_MS) {
        e.status = "queued";
        e.lastError = "Browser did not report back";
        e.updatedAt = this.stamp();
      }
      kept.push(e);
    }
    return kept;
  }

  private async commit(entries: PdfQueueEntry[]): Promise<void> {
    this.entries = entries;
    await this.store.save(entries);
  }

  /**
   * Add an item. An item already waiting is left alone; one that finished
   * or failed earlier is queued again with a fresh attempt count. With
   * `priority` the item goes ahead of the ones without it, and an item
   * already waiting is moved up.
   */
  async enqueue(
    candidate: PdfQueueCandidate,
    options: { priority?: boolean } = {},
  ): Promise<EnqueueOutcome> {
    const priority = options.priority === true;
    const entries = this.tidy(await this.all());
    const existing = entries.find((e) => e.itemKey === candidate.itemKey);
    if (
      existing &&
      (existing.status === "queued" || existing.status === "fetching")
    ) {
      if (priority) existing.priority = true;
      await this.commit(entries);
      return "already_queued";
    }
    const pending = entries.filter(
      (e) => e.status === "queued" || e.status === "fetching",
    ).length;
    if (pending >= MAX_PENDING) {
      throw new PdfQueueFullError();
    }
    const stamp = this.stamp();
    if (existing) {
      Object.assign(existing, candidate, {
        status: "queued",
        attempts: 0,
        lastError: null,
        requestedAt: stamp,
        updatedAt: stamp,
        priority,
      });
      await this.commit(entries);
      return "requeued";
    }
    entries.push({
      ...candidate,
      status: "queued",
      attempts: 0,
      lastError: null,
      requestedAt: stamp,
      updatedAt: stamp,
      priority,
    });
    await this.commit(entries);
    return "queued";
  }

  /**
   * Claim a waiting entry for a connector, or null if none, in fetchOrder.
   */
  async claimNext(): Promise<PdfQueueEntry | null> {
    const entries = this.tidy(await this.all());
    const next = entries
      .filter((e) => e.status === "queued")
      .sort(fetchOrder)[0];
    if (next) {
      next.status = "fetching";
      next.attempts += 1;
      next.updatedAt = this.stamp();
    }
    await this.commit(entries);
    return next ? { ...next } : null;
  }

  /**
   * Where a waiting item stands: 1 is next. Null if it isn't waiting.
   * `waiting` is how many items are waiting in all.
   */
  async position(
    itemKey: string,
  ): Promise<{ position: number; waiting: number } | null> {
    const waiting = (await this.all())
      .filter((e) => e.status === "queued")
      .sort(fetchOrder);
    const index = waiting.findIndex((e) => e.itemKey === itemKey);
    return index < 0 ? null : { position: index + 1, waiting: waiting.length };
  }

  /** The entry a connector is allowed to report on, or null. */
  async getClaimed(itemKey: string): Promise<PdfQueueEntry | null> {
    const entries = await this.all();
    const entry = entries.find(
      (e) => e.itemKey === itemKey && e.status === "fetching",
    );
    return entry ? { ...entry } : null;
  }

  async complete(itemKey: string): Promise<boolean> {
    const entries = await this.all();
    const entry = entries.find((e) => e.itemKey === itemKey);
    if (!entry) return false;
    entry.status = "done";
    entry.lastError = null;
    entry.updatedAt = this.stamp();
    await this.commit(entries);
    return true;
  }

  /**
   * Record a failed attempt. The entry goes back to queued until it has
   * used MAX_ATTEMPTS, unless `retry` is false (nothing more to try).
   * With `countAttempt` false the attempt is refunded -- for failures
   * that say nothing about the item, such as an expired proxy sign-in.
   */
  async fail(
    itemKey: string,
    reason: string,
    options: { retry?: boolean; countAttempt?: boolean } = {},
  ): Promise<PdfQueueStatus | null> {
    const entries = await this.all();
    const entry = entries.find((e) => e.itemKey === itemKey);
    if (!entry) return null;
    if (options.countAttempt === false && entry.attempts > 0) {
      entry.attempts -= 1;
    }
    const retry = options.retry !== false && entry.attempts < MAX_ATTEMPTS;
    entry.status = retry ? "queued" : "failed";
    entry.lastError = String(reason || "Unknown error").slice(0, 300);
    entry.updatedAt = this.stamp();
    await this.commit(entries);
    return entry.status;
  }

  async list(filter?: {
    status?: PdfQueueStatus;
    itemKeys?: string[];
  }): Promise<PdfQueueEntry[]> {
    const entries = this.tidy(await this.all());
    await this.commit(entries);
    return entries
      .filter((e) => !filter?.status || e.status === filter.status)
      .filter((e) => !filter?.itemKeys || filter.itemKeys.includes(e.itemKey))
      .map((e) => ({ ...e }));
  }

  async counts(): Promise<Record<PdfQueueStatus, number>> {
    const counts: Record<PdfQueueStatus, number> = {
      queued: 0,
      fetching: 0,
      done: 0,
      failed: 0,
    };
    for (const e of await this.list()) counts[e.status] += 1;
    return counts;
  }
}

// --- Identifier helpers (pure) ---

const DOI_RE = /^10\.\d{4,9}\/\S+$/;

/** A bare DOI from a DOI field value or an Extra line, or null. */
export function extractDOI(doiField: unknown, extra: unknown): string | null {
  let doi = typeof doiField === "string" ? doiField : "";
  if (!doi && typeof extra === "string") {
    const m = extra.match(/^\s*DOI:\s*(\S+)\s*$/im);
    if (m) doi = m[1];
  }
  doi = doi.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
  return DOI_RE.test(doi) ? doi : null;
}

/** A PMID from an Extra line, or null. */
export function extractPMID(extra: unknown): string | null {
  if (typeof extra !== "string") return null;
  const m = extra.match(/^\s*PMID:\s*(\d{1,9})\s*$/im);
  return m ? m[1] : null;
}

/** True if the bytes start with the PDF signature. */
export function looksLikePDF(bytes: Uint8Array | null | undefined): boolean {
  return (
    !!bytes &&
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

// --- Zotero-backed singleton ---

declare const Zotero: any;
declare const IOUtils: any;
declare const PathUtils: any;

const QUEUE_FILE = "zotero-mcp-pdf-queue.json";

class ZoteroQueueStore implements PdfQueueStore {
  private path(): string {
    return PathUtils.join(Zotero.DataDirectory.dir, QUEUE_FILE);
  }

  async load(): Promise<PdfQueueEntry[]> {
    try {
      if (!(await IOUtils.exists(this.path()))) return [];
      const data = await IOUtils.readJSON(this.path());
      return Array.isArray(data?.entries) ? data.entries : [];
    } catch (e) {
      ztoolkit.log(`[PdfQueue] Could not read queue file: ${e}`, "error");
      return [];
    }
  }

  async save(entries: PdfQueueEntry[]): Promise<void> {
    await IOUtils.writeJSON(
      this.path(),
      { version: 1, entries },
      { tmpPath: this.path() + ".tmp" },
    );
  }
}

let queueInstance: PdfQueue | null = null;

/** Drop the cached queue so the next call reads the file again (tests). */
export function resetPdfQueue(): void {
  queueInstance = null;
}

export function getPdfQueue(): PdfQueue {
  if (!queueInstance) {
    queueInstance = new PdfQueue(new ZoteroQueueStore());
  }
  return queueInstance;
}
