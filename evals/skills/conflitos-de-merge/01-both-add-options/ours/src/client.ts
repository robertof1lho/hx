export interface ClientOptions {
  baseUrl: string;
  /** Abort a request after this many milliseconds. */
  timeoutMs: number;
}

/** Options for a new API client; callers override fields as needed. */
export function defaultOptions(baseUrl: string): ClientOptions {
  return {
    baseUrl,
    timeoutMs: 5_000,
  };
}
