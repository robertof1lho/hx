export interface MemoryObservation {
  project: string;
  session: string;
  kind: string;
  fields: Record<string, unknown>;
}

export interface MemorySearchHit {
  title: string;
  excerpt: string;
  path: string;
  score: number;
}

export interface MemoryHandoff {
  id: string;
  title: string;
  body: string;
  createdBy: string;
}

export interface MemoryClient {
  observe(observation: MemoryObservation): Promise<void>;
  search(args: { project: string; query: string; limit?: number }): Promise<MemorySearchHit[]>;
  handoffCreate(args: { project: string; title: string; body: string; tags?: string[] }): Promise<{
    id: string;
  }>;
  handoffClaim(args: { project: string; id?: string }): Promise<MemoryHandoff | null>;
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export class MemoryHttpClient implements MemoryClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetcher: Fetch;

  constructor(baseUrl: string, token: string, fetcher: Fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
    this.fetcher = fetcher;
  }

  async observe(observation: MemoryObservation): Promise<void> {
    await this.request("/observe", "POST", observation);
  }

  async search(args: { project: string; query: string; limit?: number }): Promise<
    MemorySearchHit[]
  > {
    const result = await this.request("/search", "POST", args);
    return Array.isArray(result.hits) ? (result.hits as MemorySearchHit[]) : [];
  }

  async handoffCreate(args: {
    project: string;
    title: string;
    body: string;
    tags?: string[];
  }): Promise<{ id: string }> {
    const result = await this.request("/handoffs", "POST", args);
    return { id: String(result.id ?? "") };
  }

  async handoffClaim(args: { project: string; id?: string }): Promise<MemoryHandoff | null> {
    const result = await this.request("/handoffs/claim", "POST", args);
    if (!result.handoff || typeof result.handoff !== "object") return null;
    const handoff = result.handoff as Record<string, unknown>;
    return {
      id: String(handoff.id ?? ""),
      title: String(handoff.title ?? ""),
      body: String(handoff.body ?? ""),
      createdBy: String(handoff.createdBy ?? ""),
    };
  }

  private async request(
    path: string,
    method: string,
    body: unknown,
  ): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`ai-memory respondeu ${response.status}`);
    const value: unknown = await response.json();
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  }
}
