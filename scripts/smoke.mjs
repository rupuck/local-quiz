// Smoke test: run `npm run build` first. Starts the server and checks both entry pages.
import { spawn } from "node:child_process";
import { request } from "node:http";
import { existsSync } from "node:fs";
import { createServer, connect } from "node:net";

const tsx = process.platform === "win32" ? "node_modules/.bin/tsx.cmd" : "node_modules/.bin/tsx";
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`);
  if (!ok) failures++;
};

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, "0.0.0.0", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
    s.on("error", rej);
  });
}

function get(url) {
  return fetch(url, { cache: "no-store" }).then(async (r) => ({ status: r.status, type: r.headers.get("content-type") ?? "", text: await r.text() }));
}

function rawStatus(port, path) {
  return new Promise((res, rej) => {
    const r = request({ host: "127.0.0.1", port, path, method: "GET" }, (resp) => {
      resp.resume();
      res(resp.statusCode);
    });
    r.on("error", rej);
    r.end();
  });
}

function rawRequest(port, requestLine) {
  return new Promise((res, rej) => {
    const sock = connect(port, "127.0.0.1", () => sock.write(`${requestLine}\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
    let data = "";
    sock.on("data", (d) => (data += d));
    sock.on("close", () => res(data.split(" ")[1] ?? "none"));
    sock.on("error", rej);
    sock.setTimeout(3000, () => sock.destroy(new Error("timeout")));
  });
}

async function run(label, env) {
  console.log(`\n== ${label} ==`);
  const port = await freePort();
  const child = spawn(tsx, ["server/index.ts"], { env: { ...process.env, ...env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  try {
    for (let i = 0; i < 100 && !out.includes("Player page:"); i++) await new Promise((r) => setTimeout(r, 100));
    check(out.includes("Player page:"), "server started");
    const base = `http://127.0.0.1:${port}`;
    const host = await get(`${base}/`);
    check(host.status === 200 && host.type.startsWith("text/html") && host.text.includes("QuizLAN Host"), "GET / serves host entry");
    const play = await get(`${base}/play`);
    check(play.status === 200 && play.type.startsWith("text/html") && play.text.includes("QuizLAN Player"), "GET /play serves player entry");
    const cfg = JSON.parse((await get(`${base}/api/config`)).text);
    check(cfg.port === port, `config port is ${port}`);
    if (env.QUIZLAN_HOST_IP) check(cfg.playerUrl === `http://${env.QUIZLAN_HOST_IP}:${port}/play`, `override yields ${cfg.playerUrl}`);
    else console.log(`INFO  auto-detected source=${cfg.source} playerUrl=${cfg.playerUrl}`);
    if (cfg.address) {
      const viaUrl = await get(cfg.playerUrl);
      check(viaUrl.status === 200 && viaUrl.text.includes("QuizLAN Player"), `configured player URL loads: ${cfg.playerUrl}`);
    } else {
      console.log("SKIP  no LAN address available to load the player URL");
    }
    for (const [name, page] of [["host", host], ["player", play]]) {
      const refs = [...page.text.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      check(refs.length > 0 && refs.every((r) => r.startsWith("/")), `${name} page references only local paths`);
      for (const r of refs) {
        const a = await get(`${base}${r}`);
        check(a.status === 200, `${name} asset ${r} -> ${a.status}`);
      }
    }
    check((await rawStatus(port, "/%2e%2e/package.json")) === 404, "path traversal blocked");
    check((await rawStatus(port, "/nope")) === 404, "unknown path is 404");
    for (const target of ["//", "http://[", "/%zz", "/%00"]) {
      const status = await rawRequest(port, `GET ${target} HTTP/1.1`).catch(() => "error");
      check(["400", "404"].includes(status), `malformed target ${JSON.stringify(target)} gets a controlled ${status}`);
    }
    check(out.includes("Request failed:") === false, "no unhandled request failure logged");
    const after = await get(`${base}/play`);
    check(after.status === 200 && after.text.includes("QuizLAN Player"), "server still serves /play after bad requests");
    const head = await fetch(`${base}/`, { method: "HEAD" });
    check(head.status === 200 && (await head.text()) === "", "HEAD / returns 200 with no body");
  } finally {
    child.kill();
  }
}

if (!existsSync("dist/index.html") || !existsSync("dist/play/index.html")) {
  console.error("dist/ missing. Run `npm run build` first.");
  process.exit(1);
}
await run("override address", { QUIZLAN_HOST_IP: "127.0.0.1" });
await run("auto-detected address", { QUIZLAN_HOST_IP: "" });
console.log(failures ? `\n${failures} check(s) failed` : "\nAll smoke checks passed");
process.exit(failures ? 1 : 0);
