// Fetch wrapper around the Bento Feedback /v1 API.
// COPY this file (and types.ts) into each consumer app; each sets its own `app`.
import type {
  FeedbackItem,
  ListFilter,
  ListResponse,
  SubmitInput,
  VoteResponse,
} from './types.js';

export interface FeedbackClientOptions {
  /** Service origin + version base, e.g. "https://feedback.example/v1". */
  baseUrl: string;
  /** This consumer's namespace: 'bento' | 'splice' | a tool slug. */
  app: string;
  /** Stable per-visitor id for voting. Defaults to a localStorage-backed id. */
  voterId?: string;
  /** Supplies a Turnstile token at submit time, when the widget is present. */
  getTurnstileToken?: () => string | undefined | Promise<string | undefined>;
  /** Override fetch (tests / SSR). Defaults to global fetch. */
  fetch?: typeof fetch;
}

export interface FeedbackClient {
  /** This consumer's own feedback. */
  list(filter?: ListFilter): Promise<ListResponse>;
  /** Every app's feedback (global feed). Items carry their `app`. */
  listGlobal(filter?: ListFilter): Promise<ListResponse>;
  submit(input: SubmitInput): Promise<FeedbackItem>;
  vote(id: number, value: -1 | 0 | 1): Promise<VoteResponse>;
}

class FeedbackError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'FeedbackError';
  }
}

// Narrow view of the browser globals used, so this typechecks without DOM libs.
const browser = globalThis as unknown as {
  localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  crypto?: { randomUUID?: () => string };
};

/** Best-effort stable anonymous id; honest caveat: client-side and spoofable. */
export function anonVoterId(): string {
  const KEY = 'bento.feedback.voter';
  const rand = () => `v-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    const ls = browser.localStorage;
    let id = ls?.getItem(KEY) ?? null;
    if (!id) {
      id = browser.crypto?.randomUUID?.() ?? rand();
      ls?.setItem(KEY, id);
    }
    return id;
  } catch {
    return rand();
  }
}

export function createFeedbackClient(opts: FeedbackClientOptions): FeedbackClient {
  const f = opts.fetch ?? globalThis.fetch;
  const base = opts.baseUrl.replace(/\/$/, '');
  const voterId = opts.voterId ?? anonVoterId();

  async function send<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await f(`${base}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) msg = body.error;
      } catch {
        /* non-JSON error body */
      }
      throw new FeedbackError(res.status, msg);
    }
    return res.json() as Promise<T>;
  }

  return {
    list(filter: ListFilter = 'all') {
      const q = new URLSearchParams({ app: opts.app, filter });
      return send<ListResponse>(`/feedback?${q.toString()}`);
    },

    listGlobal(filter: ListFilter = 'all') {
      const q = new URLSearchParams({ app: '*', filter });
      return send<ListResponse>(`/feedback?${q.toString()}`);
    },

    async submit(input: SubmitInput) {
      const turnstileToken = opts.getTurnstileToken
        ? await opts.getTurnstileToken()
        : undefined;
      return send<FeedbackItem>('/feedback', {
        method: 'POST',
        body: JSON.stringify({ app: opts.app, ...input, turnstileToken }),
      });
    },

    vote(id: number, value: -1 | 0 | 1) {
      return send<VoteResponse>(`/feedback/${id}/vote`, {
        method: 'POST',
        body: JSON.stringify({ voterId, value }),
      });
    },
  };
}
