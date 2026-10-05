import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import {
  type Server,
  type Socket,
  createConnection,
  createServer as createTcpServer,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  JailOperations,
  type NetworkDenial,
  isPublicAddress,
  parseNetworkAllowlist,
  scopedMountPlan,
  startNetGateway,
} from "../../src/operations/jail.ts";
import type { RunResult } from "../../src/operations/local.ts";

const FAIL: RunResult = { exitCode: 1, stdout: "", stderr: "jail falhou", timedOut: false };

class FailingJail extends JailOperations {
  protected jailSync(): RunResult {
    return FAIL;
  }
}

test("NET.1: jailArgv do orquestrador: ai-jail --no-network -- sh -c <cmd>", () => {
  // Sem `--no-network` explícito o `~/.ai-jail` do operador (network = true) vencia: de dentro
  // do jail `curl https://proxy.golang.org/` respondia 200 (medido em 2026-10-05).
  expect(new JailOperations("/app").jailArgv("ls -la")).toEqual([
    "ai-jail",
    "--no-save-config",
    "--no-network",
    "--",
    "sh",
    "-c",
    "ls -la",
  ]);
});

test.skipIf(!Bun.which("ai-jail") || !Bun.which("curl"))(
  "NET.1: curl a um host público falha dentro do jail do orquestrador",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hx-jail-net-"));
    const r = await new JailOperations(root).run(
      "curl -sS -o /dev/null -m 5 -w '%{http_code}' https://proxy.golang.org/",
      30,
    );
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout).not.toContain("200");
  },
  30_000,
);

test("JailOperations sobe o ai-jail com cwd = root (o jail monta o cwd do processo)", () => {
  // Sem isso, com --root ≠ cwd do hx, o projeto fica FORA do sandbox e todo
  // comando falha (`cd root` → No such file) — achado ao rotear o `hx check` (D11).
  expect(new JailOperations("/projeto").spawnCwd()).toBe("/projeto");
});

test.skipIf(!Bun.which("ai-jail"))(
  "JailOperations.run executa no root mesmo com cwd do processo em outro lugar",
  async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "hx-jail-root-"));
    const r = await new JailOperations(root).run("pwd", 30);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(root);
  },
  30_000,
);

test("JailOperations encapsula cwd e escrita em comandos verificáveis", () => {
  const ops = new JailOperations("/projeto com espaço");
  expect(ops.runJailedCmd("bun test")).toBe("cd '/projeto com espaço' && bun test");
  expect(ops.writeJailedCmd("/app/a/b.txt")).toBe("mkdir -p '/app/a' && cat > '/app/a/b.txt'");
});

test("JailOperations limita o jail aos mounts e ambiente efetivos do worker", () => {
  const ops = new JailOperations("/app").forWorker({
    readPaths: ["src/**", "docs/**"],
    writePaths: ["src/**", "test/unit/**"],
    mounts: ["/opt/toolchain"],
    envAllowlist: ["CI", "API_BASE"],
  });
  const argv = ops.jailArgv("bun test");
  // F31.10: sem `--lockdown` (ele descarta --map/--rw-map); o endurecimento é explícito.
  expect(argv).not.toContain("--lockdown");
  for (const flag of ["--no-save-config", "--no-network", "--no-inherit-env", "--seccomp"]) {
    expect(argv).toContain(flag);
  }
  const pairs = (flag: string): string[] =>
    argv.flatMap((a, i) => (a === flag ? [argv[i + 1] ?? ""] : []));
  // src/** é lido e escrito: só rw (um --map ro por cima faria o ai-jail descartar o rw)
  expect(pairs("--rw-map")).toEqual(["/app/src", "/app/test/unit"]);
  expect(pairs("--map")).toEqual(["/app/docs", "/opt/toolchain"]);
  expect(pairs("--env")).toEqual(["CI", "API_BASE"]);
  expect(argv.slice(-3)).toEqual(["sh", "-c", "bun test"]);
});

test("F31.10 scopedMountPlan: ro que contém um rw é fatiado em irmãos; rw dentro de rw some; ro dentro de rw some", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-plan-"));
  for (const d of ["src/gen/deep", "src/lib", "docs", "test"])
    mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "src", "index.ts"), "");
  writeFileSync(join(root, "README.md"), "");
  const plan = scopedMountPlan(root, {
    readPaths: ["src/**", "docs/**", "README.md"],
    writePaths: ["src/gen/**", "test/**", "test/sub/**"],
  });
  expect(plan.rw).toEqual([join(root, "src/gen"), join(root, "test")]);
  expect(plan.ro.sort()).toEqual(
    [
      join(root, "src/index.ts"),
      join(root, "src/lib"),
      join(root, "docs"),
      join(root, "README.md"),
    ].sort(),
  );
  rmSync(root, { recursive: true, force: true });
});

test("F31.10 scopedMountPlan: symlink de leaf apontando para fora da raiz não é montado", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-plan-"));
  const fora = mkdtempSync(join(tmpdir(), "hx-plan-fora-"));
  mkdirSync(join(root, "src"));
  symlinkSync(fora, join(root, "docs"));
  const plan = scopedMountPlan(root, { readPaths: ["src/**", "docs/**"], writePaths: [] });
  expect(plan.ro).toEqual([join(root, "src")]);
  rmSync(root, { recursive: true, force: true });
  rmSync(fora, { recursive: true, force: true });
});

test("F31.10 scopedMountPlan: segredos dentro das áreas montadas viram máscaras; .git inteiro sem `git`", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-plan-"));
  mkdirSync(join(root, "docs", ".ssh"), { recursive: true });
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config"), "[remote]\n");
  writeFileSync(join(root, "docs", ".env"), "T=1");
  writeFileSync(join(root, "docs", ".env.example"), "T=");
  writeFileSync(join(root, "docs", "ok.md"), "ok");
  const plain = scopedMountPlan(root, { readPaths: ["docs/**"], writePaths: [] });
  expect(plain.mask.sort()).toEqual([join(root, "docs/.env"), join(root, "docs/.ssh")].sort());
  // com `git`: o projeto inteiro é ro, o .git fica visível mas SEM a config
  const withGit = scopedMountPlan(root, { readPaths: [], writePaths: [], git: true });
  expect(withGit.ro).toContain(root);
  expect(withGit.mask).toContain(join(root, ".git", "config"));
  expect(withGit.mask).not.toContain(join(root, ".git"));
  rmSync(root, { recursive: true, force: true });
});

test("JailOperations propaga falha nas operações que exigem sucesso", () => {
  const ops = new FailingJail("/app");
  expect(() => ops.readText("/app/x")).toThrow(/jail falhou/);
  expect(() => ops.writeText("/app/x", "conteúdo")).toThrow(/jail falhou/);
  expect(ops.exists("/app/x")).toBe(false);
  expect(ops.isDir("/app/x")).toBe(false);
});

test.skipIf(!Bun.which("ai-jail"))(
  "Q05.3: JailOperations.run com pipeline respeita o timeout",
  async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "hx-jail-to-"));
    const t0 = performance.now();
    const r = await new JailOperations(root).run("sleep 32 | cat", 1);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(r.timedOut).toBe(true);
  },
  15_000,
);

// ---------- SPEC-0013 Q38: rede por allowlist de domínio ----------
// ai-jail 1.21 só tem `--no-network` (netns vazio) ou `--network` irrestrito; dentro
// do lockdown nem TCP em loopback é possível (Landlock). A ponte é um gateway SOCKS5
// no host, num socket unix (alcançável através do netns), que só deixa passar
// CONNECT a hosts da allowlist, porta 443, resolvendo para endereços públicos.

test("Q38.1: parseNetworkAllowlist aceita só hostnames exatos e normaliza", () => {
  expect(parseNetworkAllowlist(["Registry.NPMjs.org", "github.com."])).toEqual([
    "registry.npmjs.org",
    "github.com",
  ]);
  expect(parseNetworkAllowlist([])).toEqual([]);
  for (const bad of [
    "*.npmjs.org",
    "https://registry.npmjs.org",
    "registry.npmjs.org:443",
    "registry.npmjs.org/x",
    "127.0.0.1",
    "::1",
    "localhost",
    "",
    "a b.com",
    "-x.com",
  ]) {
    expect(() => parseNetworkAllowlist([bad])).toThrow(/rede/);
  }
});

test("Q38.1: loopback:<porta> continua falhando fechado com a mensagem do ai-jail", () => {
  expect(() => parseNetworkAllowlist(["loopback:8317"])).toThrow(/só suporta --network irrestrito/);
});

test("Q38.1: isPublicAddress recusa loopback, privados, link-local e embutidos", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "2002:7f00:1::1",
    "64:ff9b::7f00:1",
    "2001:db8::1",
    "ff02::1",
    "not-an-ip",
  ]) {
    expect(isPublicAddress(ip)).toBe(false);
  }
  for (const ip of [
    "93.184.216.34",
    "104.16.0.1",
    "172.32.0.1",
    "2606:4700::1",
    "::ffff:8.8.8.8",
  ]) {
    expect(isPublicAddress(ip)).toBe(true);
  }
});

interface Socks5Reply {
  rep: number;
  socket: Socket;
  received: () => string;
}

// Cliente SOCKS5 mínimo (sem auth) contra o socket unix do gateway.
async function socks5(
  sock: string,
  request: { atyp: 3 | 1; host: string; port: number; cmd?: number },
): Promise<Socks5Reply> {
  const socket = createConnection(sock);
  let tail = "";
  let buf = Buffer.alloc(0);
  let state: "greet" | "reply" | "relay" = "greet";
  let resolveReply: (rep: number) => void = () => {};
  const replied = new Promise<number>((r) => {
    resolveReply = r;
  });
  socket.on("error", () => resolveReply(-1));
  socket.on("close", () => resolveReply(-1));
  socket.on("data", (d: Buffer) => {
    if (state === "relay") {
      tail += d.toString();
      return;
    }
    buf = Buffer.concat([buf, d]);
    if (state === "greet" && buf.length >= 2) {
      buf = buf.subarray(2);
      state = "reply";
      const addr =
        request.atyp === 3
          ? Buffer.concat([Buffer.from([3, request.host.length]), Buffer.from(request.host)])
          : Buffer.concat([Buffer.from([1]), Buffer.from(request.host.split(".").map(Number))]);
      const port = Buffer.alloc(2);
      port.writeUInt16BE(request.port);
      socket.write(Buffer.concat([Buffer.from([5, request.cmd ?? 1, 0]), addr, port]));
    }
    if (state === "reply" && buf.length >= 10) {
      const rep = buf[1] ?? -1;
      tail += buf.subarray(10).toString();
      state = "relay";
      resolveReply(rep);
    }
  });
  socket.write(Buffer.from([5, 1, 0]));
  const rep = await replied;
  return { rep, socket, received: () => tail };
}

interface Rig {
  sock: string;
  denials: NetworkDenial[];
  dialed: { ip: string; port: number }[];
  close(): Promise<void>;
}

async function rig(opts: { resolve?: (h: string) => Promise<string[]> } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "hx-gw-"));
  const upstream: Server = createTcpServer((c) => c.end("upstream-ok"));
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upAddr = upstream.address();
  const upPort = typeof upAddr === "object" && upAddr ? upAddr.port : 0;
  const denials: NetworkDenial[] = [];
  const dialed: { ip: string; port: number }[] = [];
  const gw = await startNetGateway({
    path: join(dir, "s"),
    hosts: ["registry.npmjs.org"],
    onDenied: (d) => denials.push(d),
    deps: {
      resolve: opts.resolve ?? (async () => ["93.184.216.34"]),
      dial: (ip, port) => {
        dialed.push({ ip, port });
        return createConnection({ host: "127.0.0.1", port: upPort });
      },
    },
  });
  return {
    sock: gw.path,
    denials,
    dialed,
    async close() {
      await gw.close();
      upstream.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("Q38.1: gateway libera só o host da allowlist (443) e repassa os bytes", async () => {
  const r = await rig();
  try {
    const ok = await socks5(r.sock, { atyp: 3, host: "registry.npmjs.org", port: 443 });
    expect(ok.rep).toBe(0);
    await Bun.sleep(100);
    expect(ok.received()).toBe("upstream-ok");
    expect(r.dialed).toEqual([{ ip: "93.184.216.34", port: 443 }]);
    expect(r.denials).toEqual([]);
    ok.socket.destroy();

    // Case-insensitive e ponto final.
    const ok2 = await socks5(r.sock, { atyp: 3, host: "REGISTRY.npmjs.org.", port: 443 });
    expect(ok2.rep).toBe(0);
    ok2.socket.destroy();

    // Subdomínio e domínio-pai NÃO herdam a liberação.
    for (const host of ["evil.registry.npmjs.org", "npmjs.org", "example.com"]) {
      const no = await socks5(r.sock, { atyp: 3, host, port: 443 });
      expect(no.rep).toBe(2);
      no.socket.destroy();
    }
    expect(r.dialed.length).toBe(2);
  } finally {
    await r.close();
  }
});

test("Q38.2: gateway emite NetworkDenial por host, porta, literal de IP e comando", async () => {
  const r = await rig();
  try {
    const a = await socks5(r.sock, { atyp: 3, host: "example.com", port: 443 });
    const b = await socks5(r.sock, { atyp: 3, host: "registry.npmjs.org", port: 80 });
    const c = await socks5(r.sock, { atyp: 1, host: "93.184.216.34", port: 443 });
    const d = await socks5(r.sock, { atyp: 3, host: "registry.npmjs.org", port: 443, cmd: 2 });
    expect([a.rep, b.rep, c.rep, d.rep]).toEqual([2, 2, 8, 7]);
    expect(r.denials.map((x) => x.reason)).toEqual([
      "host_not_allowed",
      "port_not_allowed",
      "address_type_not_supported",
      "command_not_supported",
    ]);
    expect(r.denials[0]).toEqual({ host: "example.com", port: 443, reason: "host_not_allowed" });
    expect(r.dialed).toEqual([]);
    for (const s of [a, b, c, d]) s.socket.destroy();
  } finally {
    await r.close();
  }
});

test("Q38.2: host permitido que resolve para endereço interno é negado (DNS rebinding)", async () => {
  for (const addrs of [["127.0.0.1"], ["93.184.216.34", "10.0.0.5"], ["169.254.169.254"]]) {
    const r = await rig({ resolve: async () => addrs });
    try {
      const res = await socks5(r.sock, { atyp: 3, host: "registry.npmjs.org", port: 443 });
      expect(res.rep).toBe(2);
      expect(r.denials).toEqual([
        { host: "registry.npmjs.org", port: 443, reason: "private_address" },
      ]);
      expect(r.dialed).toEqual([]);
      res.socket.destroy();
    } finally {
      await r.close();
    }
  }
});

test("Q38.1: falha de resolução responde host inalcançável, sem negação", async () => {
  const r = await rig({
    resolve: async () => {
      throw new Error("ENOTFOUND");
    },
  });
  try {
    const res = await socks5(r.sock, { atyp: 3, host: "registry.npmjs.org", port: 443 });
    expect(res.rep).toBe(4);
    expect(r.denials).toEqual([]);
    res.socket.destroy();
  } finally {
    await r.close();
  }
});

test("Q38.1: gateway derruba handshake lixo e recusa caminho de socket longo demais", async () => {
  const r = await rig();
  try {
    const s = createConnection(r.sock);
    await new Promise<void>((res) => s.on("connect", () => res()));
    const closed = new Promise<void>((res) => s.on("close", () => res()));
    s.write(Buffer.alloc(2000, 0x41));
    await closed;
  } finally {
    await r.close();
  }
  await expect(
    startNetGateway({ path: `/tmp/${"x".repeat(120)}`, hosts: ["registry.npmjs.org"] }),
  ).rejects.toThrow(/caminho/);
});

test("Q38.1: jailArgv com rede mapeia o socket e exporta o proxy, mantendo lockdown e --no-network", () => {
  const ops = new JailOperations("/app").forWorker({
    readPaths: [],
    writePaths: [],
    mounts: [],
    envAllowlist: [],
    network: ["registry.npmjs.org"],
  });
  const gw = { dir: "/app/.ai/runs/.net-abc123", sock: "/app/.ai/runs/.net-abc123/s" };
  const argv = ops.jailArgv("curl x", gw);
  expect(argv).not.toContain("--lockdown");
  expect(argv).toContain("--no-network");
  expect(argv).toContain("--no-inherit-env");
  expect(argv[argv.indexOf("--map") + 1]).toBe("/app/.ai/runs/.net-abc123");
  expect(argv.slice(-3)).toEqual([
    "sh",
    "-c",
    "export ALL_PROXY='socks5h://localhost/app/.ai/runs/.net-abc123/s' all_proxy='socks5h://localhost/app/.ai/runs/.net-abc123/s'; curl x",
  ]);
  // Sem gateway, nada muda (operações síncronas nunca recebem rede).
  expect(ops.jailArgv("true")).not.toContain("--map");
  // Caminho com caracteres que quebrariam a URL do proxy falha fechado.
  expect(() => ops.jailArgv("x", { dir: "/a b", sock: "/a b/s" })).toThrow(/caminho/);
});

test.skipIf(!Bun.which("ai-jail") || !Bun.which("curl"))(
  "Q38.1–2: integração ai-jail — só o host da allowlist sai; o resto falha e emite network_denied",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hx-jail-net-"));
    mkdirSync(join(root, "src"), { recursive: true });
    const upstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("npm-ok"),
    });
    const denials: NetworkDenial[] = [];
    const netBefore = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith("hx-net-")));
    const ops = new JailOperations(root, 30).forWorker(
      {
        readPaths: ["src/**"],
        writePaths: [],
        mounts: [],
        envAllowlist: [],
        network: ["registry.npmjs.org"],
      },
      {
        onDenied: (d) => denials.push(d),
        deps: {
          resolve: async () => ["93.184.216.34"],
          dial: () => createConnection({ host: "127.0.0.1", port: upstream.port ?? 0 }),
        },
      },
    );
    try {
      // http:// em :443 — o gateway é TCP puro; evita certificado no teste.
      const allowed = await ops.run("curl -sS --max-time 10 http://registry.npmjs.org:443/", 30);
      expect(allowed.stdout).toBe("npm-ok");
      expect(allowed.exitCode).toBe(0);

      const blocked = await ops.run("curl -sS --max-time 10 http://example.com:443/", 30);
      expect(blocked.exitCode).not.toBe(0);
      expect(denials).toEqual([{ host: "example.com", port: 443, reason: "host_not_allowed" }]);

      // Sem passar pelo gateway não há rota: o netns do jail não alcança o host.
      const direct = await ops.run(
        `curl -sS --max-time 5 --noproxy '*' http://127.0.0.1:${upstream.port}/`,
        30,
      );
      expect(direct.exitCode).not.toBe(0);
      expect(direct.stdout).toBe("");

      // O diretório do socket não vaza entre execuções (fica fora do projeto, em tmpdir).
      const leaked = readdirSync(tmpdir()).filter(
        (n) => n.startsWith("hx-net-") && !netBefore.has(n),
      );
      expect(leaked).toEqual([]);
      expect(readdirSync(root)).not.toContain(".ai");
    } finally {
      upstream.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  60_000,
);
