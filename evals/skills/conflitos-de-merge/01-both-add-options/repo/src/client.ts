export interface ClientOptions {
  baseUrl: string;
}

/** Options for a new API client; callers override fields as needed. */
export function defaultOptions(baseUrl: string): ClientOptions {
  return {
    baseUrl,
  };
}
