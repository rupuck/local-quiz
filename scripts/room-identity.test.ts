// Room protocol + player identity test. Runs the real server as a child process and drives it with
// independent Socket.IO clients (host and two players). This is a simulated, in-process-network test,
// not a physical phone run. Requires `npm run build` first (the server needs dist/).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { after, before, describe, it } from "node:test";
import { io, type Socket } from "socket.io-client";
import { parseCreateRoom, parseJoin, parseReconnect, type RoomSnapshot } from "../shared/protocol";

let child: ChildProcess;
let base = "";
let hostKey = "";
const sockets: Socket[] = [];
const allSnapshots: RoomSnapshot[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function client(): Promise<Socket> {
  const s = io(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  sockets.push(s);
  s.on("room:snapshot", (snap: RoomSnapshot) => allSnapshots.push(snap));
  return new Promise((resolve, reject) => {
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(s: Socket, event: string, payload: unknown): Promise<any> {
  return s.timeout(3000).emitWithAck(event, payload);
}

function waitSnapshot(s: Socket, pred: (snap: RoomSnapshot) => boolean): Promise<RoomSnapshot> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      s.off("room:snapshot", onSnap);
      reject(new Error("timed out waiting for snapshot"));
    }, 3000);
    const onSnap = (snap: RoomSnapshot) => {
      if (!pred(snap)) return;
      clearTimeout(timer);
      s.off("room:snapshot", onSnap);
      resolve(snap);
    };
    s.on("room:snapshot", onSnap);
  });
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: String(port), QUIZLAN_HOST_IP: "127.0.0.1", QUIZLAN_HOST_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout?.on("data", (d) => (out += d));
  child.stderr?.on("data", (d) => (out += d));
  for (let i = 0; i < 100 && !out.includes("Player page:"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(out.includes("Player page:"), `server did not start: ${out}`);
  const res = await fetch(`${base}/api/host-key`);
  assert.equal(res.status, 200);
  hostKey = ((await res.json()) as { hostKey: string }).hostKey;
  assert.ok(hostKey.length >= 16);
});

after(() => {
  for (const s of sockets) s.close();
  child?.kill();
});

describe("shared validators", () => {
  it("accept well-formed and reject malformed payloads", () => {
    assert.equal(parseJoin({ roomCode: " abcd ", nickname: " Ann " }).ok, true);
    for (const bad of [null, undefined, [], "x", 7, {}, { roomCode: "ABCD" }, { roomCode: "ABCD", nickname: 1 },
      { roomCode: "ABCD", nickname: "" }, { roomCode: "ABCD", nickname: "x".repeat(21) },
      { roomCode: "ABCD", nickname: "bad\u0007" }, { roomCode: "ABCD", nickname: "ok", extra: 1 },
      { roomCode: "ABIO", nickname: "ok" }]) {
      assert.equal(parseJoin(bad).ok, false, JSON.stringify(bad));
    }
    assert.equal(parseReconnect({ roomCode: "ABCD", nickname: "Ann" }).ok, false);
    assert.equal(parseReconnect({ roomCode: "ABCD", token: "short" }).ok, false);
    assert.equal(parseCreateRoom({}).ok, true);
    assert.equal(parseCreateRoom({ a: 1 }).ok, false);
  });
});

describe("room identity over Socket.IO", () => {
  it("authorizes host, joins, reconnects with token, and rejects bad input", async () => {
    const host = await client();
    const alice1 = await client();
    const bob = await client();

    // Host authorization is separate from the join code.
    assert.equal((await call(host, "room:create", {})).error.code, "UNAUTHORIZED");
    assert.equal((await call(host, "host:authorize", { hostKey: "wrong-key-value-123" })).error.code, "UNAUTHORIZED");
    assert.equal((await call(host, "host:authorize", { hostKey })).ok, true);
    const created = await call(host, "room:create", {});
    assert.equal(created.ok, true);
    const roomCode: string = created.roomCode;
    assert.match(roomCode, /^[A-HJ-NP-Z2-9]{4}$/);
    assert.deepEqual(created.snapshot.players, []);

    // A player cannot create rooms, even knowing the room code.
    assert.equal((await call(alice1, "room:create", {})).error.code, "UNAUTHORIZED");

    // Two independent players join.
    const hostSees1 = waitSnapshot(host, (s) => s.players.length === 1);
    const joinA = await call(alice1, "player:join", { roomCode, nickname: "Alice" });
    assert.equal(joinA.ok, true);
    assert.match(joinA.token, /^[A-Za-z0-9_-]{43}$/);
    await hostSees1;
    const joinB = await call(bob, "player:join", { roomCode: roomCode.toLowerCase(), nickname: "Bob" });
    assert.equal(joinB.ok, true);
    assert.equal(joinB.snapshot.players.length, 2);
    assert.notEqual(joinA.playerId, joinB.playerId);

    // Refresh: Alice's first connection drops, a new connection resumes with the token.
    const hostSeesOffline = waitSnapshot(host, (s) => s.players.some((p) => p.id === joinA.playerId && !p.connected));
    alice1.close();
    await hostSeesOffline;
    const alice2 = await client();
    const hostSeesBack = waitSnapshot(host, (s) => s.players.every((p) => p.connected));
    const resumed = await call(alice2, "player:reconnect", { roomCode, token: joinA.token });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.playerId, joinA.playerId);
    const back = await hostSeesBack;
    assert.equal(back.players.length, 2);
    assert.deepEqual(back.players.map((p) => p.id).sort(), [joinA.playerId, joinB.playerId].sort());
    assert.equal(resumed.snapshot.players.filter((p: { nickname: string }) => p.nickname === "Alice").length, 1);

    // A nickname alone never reclaims an identity.
    const intruder = await client();
    assert.equal((await call(intruder, "player:join", { roomCode, nickname: "alice" })).error.code, "NICKNAME_TAKEN");
    assert.equal((await call(intruder, "player:reconnect", { roomCode, nickname: "Alice" })).error.code, "INVALID_PAYLOAD");
    const forged = "A".repeat(43);
    assert.equal((await call(intruder, "player:reconnect", { roomCode, token: forged })).error.code, "INVALID_TOKEN");
    assert.equal((await call(intruder, "player:reconnect", { roomCode: "ZZZZ", token: joinA.token })).ok, false);

    // Malformed input is rejected without crashing the server.
    for (const bad of [null, [], "x", { roomCode }, { roomCode, nickname: 5 }, { roomCode, nickname: "x".repeat(21) }, { roomCode, nickname: "ok", extra: true }]) {
      const r = await call(intruder, "player:join", bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(r.error.code, "INVALID_PAYLOAD");
    }
    intruder.emit("player:join", { roomCode }); // malformed and no ack callback: must not crash the server
    intruder.emit("player:join");
    assert.equal((await call(host, "host:authorize", 42)).error.code, "INVALID_PAYLOAD");

    // Roster is unchanged: exactly one Alice (same id) and one Bob.
    const check = await client();
    const probe = await call(check, "player:reconnect", { roomCode, token: joinA.token });
    assert.equal(probe.playerId, joinA.playerId);
    const names = probe.snapshot.players.map((p: { nickname: string }) => p.nickname);
    assert.equal(names.filter((n: string) => n === "Alice").length, 1);
    assert.equal(names.filter((n: string) => n === "Bob").length, 1);
    assert.equal(names.length, 2);

    // No private state in any broadcast or acked snapshot.
    const dump = JSON.stringify([allSnapshots, created.snapshot, resumed.snapshot, probe.snapshot]);
    for (const secret of [hostKey, joinA.token, joinB.token]) assert.ok(!dump.includes(secret));
    for (const snap of allSnapshots) {
      assert.deepEqual(Object.keys(snap).sort(), ["phase", "players", "revision", "roomCode"]);
      for (const p of snap.players) assert.deepEqual(Object.keys(p).sort(), ["connected", "id", "nickname"]);
    }
  });
});
