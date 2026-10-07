export interface ClientOptions {
  baseUrl: string;
  /** Retry a failed idempotent request this many times. */
  retries: number;
}

/** Options for a new API client; callers override fields as needed. */
export function defaultOptions(baseUrl: string): ClientOptions {
  return {
    baseUrl,
    retries: 3,
  };
}
