// Stub de `react-devtools-core` para o executável portátil (scripts/build.mjs).
// O ink só o carrega com DEV=true; o pacote real não é dependência do hx, e
// deixá-lo externo faz o bundle quebrar ao iniciar. Com o stub, DEV=true é no-op.
export default {
  connectToDevTools(): void {},
};
