// SPEC-0013 Q54: modos de permissão do run. Módulo folha (o config o importa sem puxar o
// classificador e as ferramentas).
export type PermissionMode = "strict" | "auto";
export const PERMISSION_MODES: readonly PermissionMode[] = ["strict", "auto"];
