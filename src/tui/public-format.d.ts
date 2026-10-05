// Tipos das funções puras de `public/format.js` (módulo ES da interface web), reaproveitadas pela TUI.
declare module "*/public/format.js" {
  export function formatDateTime(iso: unknown): string;
  export function formatTime(iso: unknown): string;
  export function formatDuration(seconds: unknown): string;
  export function formatUsd(value: unknown): string;
  export function formatTokens(value: unknown): string;
  export function outcomeClass(outcome: unknown): "completed" | "failed" | "running" | "empty" | "unknown";
  export function outcomeLabel(outcome: unknown): string;
  export function isAlertEvent(event: unknown): boolean;
}
