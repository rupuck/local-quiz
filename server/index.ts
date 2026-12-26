import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { attachRealtime, isLocalHostRequest, resolveHostKey } from "./realtime";
import { QuizCatalog } from "./quiz-catalog";

const DIST = resolve(fileURLToPath(new URL("../dist", import.meta.url)));
const QUIZZES = resolve(fileURLToPath(new URL("../quizzes", import.meta.url)));

interface Candidate {
  name: string;
  address: string;
  rank: number;
}

const VIRTUAL_IFACE = /^(lo|utun|awdl|llw|bridge|gif|stf|ap|anpi|docker|veth|vmnet|vboxnet|br-|tailscale|zt)/i;

function isPrivateIPv4(a: string): boolean {
  const p = a.split(".").map(Number);
  return (
    p[0] === 10 ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168)
  );
}

export function isValidIPv4(a: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  return !!m && m.slice(1).every((n) => Number(n) <= 255);
}

function listCandidates(): Candidate[] {
  const out: Candidate[] = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    if (VIRTUAL_IFACE.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal || !isPrivateIPv4(a.address)) continue;
      let rank = a.address.startsWith("192.168.") ? 0 : a.address.startsWith("10.") ? 1 : 2;
      if (name === "en0") rank -= 10; // Wi-Fi on most MacBooks
      out.push({ name, address: a.address, rank });
    }
  }
  return out.sort((x, y) => x.rank - y.rank);
}

function parseArgs(argv: string[]): { port?: string; hostIp?: string } {
  const r: { port?: string; hostIp?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--port") r.port = argv[++i];
    else if (argv[i] === "--host-ip") r.hostIp = argv[++i];
  }
  return r;
}

const args = parseArgs(process.argv.slice(2));
const portText = args.port ?? process.env.PORT ?? "3000";
const port = Number(portText);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`Invalid port "${portText}". Use a number from 1 to 65535.`);
  process.exit(1);
}

const override = args.hostIp ?? process.env.QUIZLAN_HOST_IP;
if (override && !isValidIPv4(override)) {
  console.error(`Invalid QUIZLAN_HOST_IP "${override}". Use an IPv4 address such as 192.168.1.20.`);
  process.exit(1);
}

let hostKey: string;
try {
  hostKey = resolveHostKey(process.env.QUIZLAN_HOST_KEY);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const candidates = listCandidates();
let address: string | null = null;
let source: "override" | "auto" | "none" = "none";
let warning: string | null = null;
if (override) {
  address = override;
  source = "override";
} else if (candidates.length > 0) {
  address = candidates[0].address;
  source = "auto";
} else {
  warning = "No private Wi-Fi/LAN address found. Connect to Wi-Fi, or set QUIZLAN_HOST_IP.";
}

const playerUrl = `http://${address ?? "localhost"}:${port}/play`;
const config = {
  port,
  address,
  source,
  playerUrl,
  candidates: candidates.map(({ name, address: a }) => ({ name, address: a })),
  warning,
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".map": "application/json",
};

async function resolveFile(pathname: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  let rel = normalize(decoded).replace(/^([/\\])+/, "");
  const full = resolve(join(DIST, rel));
  if (full !== DIST && !full.startsWith(DIST + sep)) return null;
  try {
    const s = await stat(full);
    if (s.isDirectory()) {
      const index = join(full, "index.html");
      return (await stat(index)).isFile() ? index : null;
    }
    return s.isFile() ? full : null;
  } catch {
    return null;
  }
}

function sendError(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent || res.writableEnded) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
  res.end(message);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  let url: URL;
  try {
    url = new URL(req.url ?? "/", "http://localhost");
  } catch {
    sendError(res, 400, "Bad request");
    return;
  }
  if (url.pathname === "/api/config") {
    res.writeHead(200, { "Content-Type": TYPES[".json"], "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : JSON.stringify(config));
    return;
  }
  // Host authorization secret: only handed to pages opened on the MacBook itself (loopback).
  if (url.pathname === "/api/host-key") {
    if (!isLocalHostRequest(req)) {
      sendError(res, 403, "Forbidden");
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[".json"], "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : JSON.stringify({ hostKey }));
    return;
  }
  let pathname = url.pathname;
  if (pathname === "/play") pathname = "/play/";
  const file = await resolveFile(pathname);
  if (!file) {
    sendError(res, 404, "Not found");
    return;
  }
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR") sendError(res, 404, "Not found");
    else sendError(res, 500, "Internal server error");
    return;
  }
  const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  const cache = file.endsWith(".html") ? "no-store" : "public, max-age=3600";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": cache, "Content-Length": body.length });
  res.end(req.method === "HEAD" ? undefined : body);
}

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("Request failed:", err instanceof Error ? err.message : err);
    sendError(res, 500, "Internal server error");
  });
});

const defaultQuiz = process.env.QUIZLAN_QUIZ || join(QUIZZES, "sample.json");
attachRealtime(server, { hostKey, catalog: new QuizCatalog(QUIZZES, resolve(defaultQuiz)) });

server.on("clientError", (_err, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  else socket.destroy();
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use. Try: PORT=3001 npm start`);
  } else {
    console.error(err.message);
  }
  process.exit(1);
});

try {
  await stat(join(DIST, "index.html"));
} catch {
  console.error("dist/ is missing. Run `npm start` (builds first) or `npm run build`.");
  process.exit(1);
}

server.listen(port, "0.0.0.0", () => {
  console.log("QuizLAN is running.");
  console.log(`  Host page:   http://localhost:${port}/`);
  console.log(`  Player page: ${playerUrl}`);
  if (warning) console.log(`  Warning: ${warning}`);
  if (candidates.length > 1 && source === "auto") {
    console.log("  Multiple addresses found. To pick another: QUIZLAN_HOST_IP=<ip> npm start");
    for (const c of candidates) console.log(`    ${c.address} (${c.name})`);
  }
});
