export class FactoryApiError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
  ) {
    super(message);
  }
}

export class FactoryClient {
  constructor(
    readonly baseUrl: string,
    private readonly authorization: string | null,
  ) {}

  private headers(accept: string): Record<string, string> {
    return this.authorization ? { accept, authorization: this.authorization } : { accept };
  }

  private async open(path: string, accept: string, signal?: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, { headers: this.headers(accept), signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new FactoryApiError(null, `The factory at ${this.baseUrl} does not answer.`);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new FactoryApiError(res.status, typeof body?.error === 'string' ? body.error : res.statusText);
    }
    return res;
  }

  async getJson<T>(path: string): Promise<T> {
    const res = await this.open(path, 'application/json');
    return (await res.json()) as T;
  }

  stream(path: string, signal: AbortSignal): Promise<Response> {
    return this.open(path, 'text/event-stream', signal);
  }
}
