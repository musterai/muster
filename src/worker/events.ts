// File: src/worker/events.ts
//
// Live board events for the worker: one SSE stream per project
// (GET /api/v1/projects/:id/events/stream, the same stream the web UI uses).
// Any card event wakes the worker so it reacts at once instead of on its next
// poll. The stream reconnects with Last-Event-ID, so the server replays what
// was missed; polling stays as a slow safety net.

export interface BoardEvent {
  id?: string;
  entity_type?: string;
  entity_id?: string;
  action?: string;
}

/** Wakes a sleeping worker loop early. */
export class Waker {
  private pending = false;
  private resolve: (() => void) | null = null;

  wake(): void {
    this.pending = true;
    this.resolve?.();
  }

  /** Resolves after `ms`, on wake(), or on abort; a wake that came earlier counts. */
  wait(ms: number, signal?: AbortSignal): Promise<void> {
    if (this.pending || signal?.aborted) {
      this.pending = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.resolve = null;
        this.pending = false;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.resolve = done;
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

/** Parses one SSE message block into its data and id. */
function parseMessage(block: string): { id?: string; data?: string } {
  let id: string | undefined;
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('id:')) id = line.slice(3).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  return { id, data: data.length ? data.join('\n') : undefined };
}

export interface WatchOptions {
  server: string;
  token: string;
  projectId: string;
  onEvent: (event: BoardEvent) => void;
  /** Connected or not, for choosing the poll interval. */
  onStatus?: (connected: boolean) => void;
  log?: (message: string) => void;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Reconnect delays in ms; grows to the last value. */
  backoff?: number[];
}

/** Keeps a project's event stream open until the signal aborts. */
export async function watchProject(options: WatchOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const backoff = options.backoff ?? [1_000, 5_000, 15_000, 60_000];
  let lastEventId: string | undefined;
  let attempt = 0;
  while (!options.signal.aborted) {
    try {
      const res = await fetchImpl(`${options.server}/api/v1/projects/${encodeURIComponent(options.projectId)}/events/stream`, {
        headers: {
          Authorization: `Bearer ${options.token}`,
          Accept: 'text/event-stream',
          ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
        },
        signal: options.signal,
      });
      if (!res.ok || !res.body) throw new Error(`event stream returned ${res.status}`);
      options.onStatus?.(true);
      attempt = 0;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let split: number;
        while ((split = buffer.indexOf('\n\n')) !== -1) {
          const message = parseMessage(buffer.slice(0, split));
          buffer = buffer.slice(split + 2);
          if (message.id) lastEventId = message.id;
          if (!message.data) continue; // keep-alive comments and the like
          try {
            options.onEvent(JSON.parse(message.data));
          } catch {
            options.onEvent({});
          }
        }
      }
      throw new Error('event stream closed');
    } catch (err: any) {
      options.onStatus?.(false);
      if (options.signal.aborted) return;
      const delay = backoff[Math.min(attempt, backoff.length - 1)];
      attempt += 1;
      options.log?.(`event stream for project ${options.projectId} lost (${err.message}); retrying in ${Math.round(delay / 1000)}s`);
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, delay);
        options.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(undefined); }, { once: true });
      });
    }
  }
}
