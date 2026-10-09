// JSON de statusline do Claude Code para os testes do ADR-0040.
export function statusJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: "sess-1",
    session_name: "refatora o login",
    transcript_path: "/home/u/.claude/projects/x/sess-1.jsonl",
    cwd: "/p/app",
    workspace: { current_dir: "/p/app", project_dir: "/p/app" },
    version: "2.1.0",
    model: { id: "claude-opus-4-1", display_name: "Opus" },
    effort: { level: "high" },
    thinking: { enabled: true },
    permission_mode: "auto",
    cost: {
      total_cost_usd: 1.5,
      total_duration_ms: 60_000,
      total_api_duration_ms: 20_000,
      total_lines_added: 10,
      total_lines_removed: 2,
    },
    context_window: {
      total_input_tokens: 1000,
      total_output_tokens: 200,
      context_window_size: 200_000,
      used_percentage: 12,
      current_usage: {
        input_tokens: 50,
        output_tokens: 20,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 40,
      },
    },
    prompt_cache: { hit_rate: 0.9, note: "x".repeat(500) },
    rate_limits: { five_hour: { used_percentage: 30, resets_at: "2026-10-08T12:00:00Z" } },
    ...over,
  };
}
