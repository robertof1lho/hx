import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { SessionStatus } from "./providers.ts";

export const truncate = (s: string, n: number) => {
  if (s.length <= n) return s;
  // n <= 0 não cabe nem a reticência — devolver "…" estouraria o padEnd.
  return n <= 0 ? "" : `${s.slice(0, n - 1)}…`;
};
export const relativeTime = (date: Date) => {
  const s = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};
export const formatNumber = (n: number) => new Intl.NumberFormat("pt-BR").format(n);

export function Divider({ title, width = 76 }: { title?: string; width?: number }): ReactElement {
  const usable = Math.max(12, width);
  return (
    <Text dimColor>
      {title
        ? `──── ${title} ${"─".repeat(Math.max(1, usable - title.length - 6))}`
        : "─".repeat(usable)}
    </Text>
  );
}
const STATUS: Record<
  SessionStatus,
  { icon: string; color: "yellow" | "cyan" | "green" | "red" | "gray"; label: string }
> = {
  "awaiting-input": { icon: "✻", color: "yellow", label: "aguardando" },
  working: { icon: "∙", color: "cyan", label: "executando" },
  completed: { icon: "✓", color: "green", label: "concluída" },
  failed: { icon: "✗", color: "red", label: "falhou" },
  paused: { icon: "◌", color: "gray", label: "pausada" },
};
export function StatusBadge({ status }: { status: SessionStatus }): ReactElement {
  const v = STATUS[status];
  return (
    <Text color={v.color}>
      {v.icon} {v.label}
    </Text>
  );
}
export function ProgressBar({
  value,
  width = 22,
}: { value: number; width?: number }): ReactElement {
  const clamped = Math.max(0, Math.min(1, value));
  const full = Math.round(clamped * width);
  return (
    <Text>
      {"█".repeat(full)}
      <Text dimColor>{"░".repeat(width - full)}</Text>
    </Text>
  );
}
export function Sparkline({ values }: { values: number[] }): ReactElement {
  const chars = "▁▂▃▄▅▆▇█";
  const max = Math.max(...values, 0);
  return (
    <Text color="cyan">
      {values
        .map(
          (v) =>
            chars[
              Math.min(chars.length - 1, Math.round((v / Math.max(max, 1)) * (chars.length - 1)))
            ],
        )
        .join("")}
    </Text>
  );
}
export function Panel({
  title,
  children,
}: { title: string; children: ReactElement | ReactElement[] | null }): ReactElement {
  return (
    <Box borderStyle="round" borderColor="gray" paddingX={1} flexDirection="column">
      <Text bold>{title}</Text>
      {children}
    </Box>
  );
}
export function FooterHints({ text }: { text: string }): ReactElement {
  return <Text dimColor>{text}</Text>;
}
