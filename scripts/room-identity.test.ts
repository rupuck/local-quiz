// Room protocol + player identity test. Runs the real server as a child process and drives it with
// independent Socket.IO clients (host and two players). This is a simulated, in-process-network test,
// not a physical phone run. Requires `npm run build` first (the server needs dist/).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { io, type Socket } from "socket.io-client";
import { parseCreateRoom, parseJoin, parseReconnect, type RoomSnapshot } from "../shared/protocol";
import type { GameView, PlayerGameView } from "../shared/game";
import { Game } from "../server/game";
import { parseQuiz } from "../server/quiz";
import { QuizCatalog } from "../server/quiz-catalog";
import { attachRealtime } from "../server/realtime";

let child: ChildProcess;
let base = "";
let hostKey = "";
let fixtureDir: string;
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

function client(url = base): Promise<Socket> {
  const s = io(url, { transports: ["websocket"], forceNew: true, reconnection: false });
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

function waitGame(s: Socket, pred: (snap: GameView) => boolean, timeout = 3000): Promise<GameView> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      s.off("game:snapshot", onSnap);
      reject(new Error("timed out waiting for game snapshot"));
    }, timeout);
    const onSnap = (snap: GameView) => {
      if (!pred(snap)) return;
      clearTimeout(timer);
      s.off("game:snapshot", onSnap);
      resolve(snap);
    };
    s.on("game:snapshot", onSnap);
  });
}

before(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "quizlan-test-"));
  const sample = JSON.parse(await readFile("quizzes/sample.json", "utf8"));
  sample.scoring.timeLimit = 1;
  const quizPath = join(fixtureDir, "quick.json");
  await writeFile(quizPath, JSON.stringify(sample));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: String(port), QUIZLAN_HOST_IP: "127.0.0.1", QUIZLAN_HOST_KEY: "", QUIZLAN_QUIZ: quizPath },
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

after(async () => {
  for (const s of sockets) s.close();
  child?.kill();
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true });
});

describe("shared validators", () => {
  it("accept well-formed and reject malformed payloads", () => {
    assert.equal(parseJoin({ roomCode: " 000123 ", nickname: " Ann " }).ok, true);
    for (const bad of [null, undefined, [], "x", 7, {}, { roomCode: "123456" }, { roomCode: "123456", nickname: 1 },
      { roomCode: "123456", nickname: "" }, { roomCode: "123456", nickname: "x".repeat(17) },
      { roomCode: "123456", nickname: "bad\u0007" }, { roomCode: "123456", nickname: "ok", extra: 1 },
      { roomCode: "12A345", nickname: "ok" }]) {
      assert.equal(parseJoin(bad).ok, false, JSON.stringify(bad));
    }
    assert.equal(parseReconnect({ roomCode: "123456", nickname: "Ann" }).ok, false);
    assert.equal(parseReconnect({ roomCode: "123456", token: "short" }).ok, false);
    assert.equal(parseCreateRoom({}).ok, true);
    assert.equal(parseCreateRoom({ quizId: "quiz.json" }).ok, true);
    assert.equal(parseCreateRoom({ quizId: "../quiz.json" }).ok, false);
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
    const sets = await call(host, "quiz:list", {});
    assert.equal(sets.defaultId, "@default");
    assert.ok(sets.quizzes.some((quiz: { id: string; filename: string }) => quiz.id === sets.defaultId && quiz.filename === "quick.json"));
    const created = await call(host, "room:create", {});
    assert.equal(created.ok, true);
    const roomCode: string = created.roomCode;
    assert.match(roomCode, /^\d{6}$/);
    assert.deepEqual(created.snapshot.players, []);

    // A player cannot create rooms, even knowing the room code.
    assert.equal((await call(alice1, "room:create", {})).error.code, "UNAUTHORIZED");

    // Two independent players join.
    const hostSees1 = waitSnapshot(host, (s) => s.players.length === 1);
    const joinA = await call(alice1, "player:join", { roomCode, nickname: "Alice" });
    assert.equal(joinA.ok, true);
    assert.match(joinA.token, /^[A-Za-z0-9_-]{43}$/);
    await hostSees1;
    const joinB = await call(bob, "player:join", { roomCode, nickname: "Bob" });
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
    assert.equal((await call(alice2, "player:reconnect", { roomCode, token: joinB.token })).error.code, "ALREADY_JOINED");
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
    assert.equal((await call(intruder, "player:reconnect", { roomCode: "not-a-code", token: joinA.token })).ok, false);

    // Malformed input is rejected without crashing the server.
    for (const bad of [null, [], "x", { roomCode }, { roomCode, nickname: 5 }, { roomCode, nickname: "x".repeat(17) }, { roomCode, nickname: "ok", extra: true }]) {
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

  it("runs ten questions to the podium with eight clients and restores an accepted answer", async () => {
    let host = await client();
    await call(host, "host:authorize", { hostKey });
    await call(host, "room:current", {});
    assert.equal((await call(host, "game:control", { action: "start" })).ok, true);
    assert.equal((await call(host, "game:control", { action: "end" })).ok, true);
    assert.equal((await call(host, "room:close", {})).ok, true);
    const { roomCode } = await call(host, "room:create", {});
    const clients = await Promise.all(Array.from({ length: 8 }, () => client()));
    const dropped = await client();
    const remove = await call(dropped, "player:join", { roomCode, nickname: "Remove me" });
    assert.equal((await call(host, "lobby:kick", { playerId: remove.playerId })).ok, true);
    assert.equal((await call(dropped, "player:reconnect", { roomCode, token: remove.token })).error.code, "INVALID_TOKEN");
    assert.equal((await call(host, "lobby:lock", { locked: true })).ok, true);
    assert.equal((await call(clients[0], "player:join", { roomCode, nickname: "Player 1" })).error.code, "ROOM_LOCKED");
    assert.equal((await call(host, "lobby:lock", { locked: false })).ok, true);
    const seats = await Promise.all(clients.map((socket, i) => call(socket, "player:join", { roomCode, nickname: "Player " + (i + 1) })));
    assert.ok(seats.every((seat) => seat.ok));
    assert.equal((await call(host, "room:current", {})).snapshot.players.length, 8);
    const quiz = parseQuiz(JSON.parse(await readFile("quizzes/sample.json", "utf8")));

    for (let index = 0; index < quiz.questions.length; index++) {
      const roundId = index + 1;
      const section = index < 4 ? "Science" : "Fun Facts";
      const started = waitGame(host, (state) => state.phase === "question" && state.round?.id === roundId);
      assert.equal((await call(host, "game:control", { action: index ? "next" : "start" })).ok, true);
      const round = (await started).round;
      assert.ok(round && round.mode !== "buzzer");
      assert.equal(round.section, section);
      assert.equal(round.correctChoice, undefined);
      assert.equal(round.counts, undefined);
      const question = quiz.questions[index];
      assert.notEqual(question.mode, "buzzer");
      const correct = question.answer;
      assert.ok(typeof correct === "number");
      if (!index) {
        assert.equal((await call(host, "game:control", { action: "pause" })).ok, true);
        assert.equal((await call(clients[0], "game:answer", { roundId, choice: correct })).ok, false);
        assert.equal((await call(host, "game:control", { action: "resume" })).ok, true);
      }
      const revealed = waitGame(host, (state) => state.phase === "reveal" && state.round?.id === roundId);
      const answering = index === 0 ? clients.slice(0, 7) : clients;
      const answers = await Promise.all(answering.map((socket) => call(socket, "game:answer", { roundId, choice: correct })));
      assert.ok(answers.every((result) => result.ok));
      if (!index) {
        const duplicate = await call(clients[0], "game:answer", { roundId, choice: (correct + 1) % round.choices.length });
        assert.equal(duplicate.choice, correct);
        clients[0].close();
        clients[0] = await client();
        const personal = new Promise<PlayerGameView>((resolve) => clients[0].once("game:player", resolve));
        const recovered = await call(clients[0], "player:reconnect", { roomCode, token: seats[0].token });
        assert.equal(recovered.playerId, seats[0].playerId);
        assert.deepEqual((await personal).answer, { roundId, choice: correct });
      }
      const result = await revealed;
      const revealedRound = result.round;
      assert.ok(revealedRound && revealedRound.mode !== "buzzer");
      assert.equal(revealedRound.section, section);
      assert.equal(revealedRound.correctChoice, correct);
      assert.equal(revealedRound.counts?.[correct], answering.length);
      if (!index) assert.equal((await call(clients[7], "game:answer", { roundId, choice: correct })).ok, false);
      assert.equal((await call(host, "game:control", { action: "next" })).ok, true);

      if (!index) {
        host.close();
        host = await client();
        await call(host, "host:authorize", { hostKey });
        const standings = waitGame(host, (state) => state.phase === "standings");
        const current = await call(host, "room:current", {});
        assert.equal(current.snapshot.roomCode, roomCode);
        assert.equal((await standings).standings.length, 8);
      }
    }
    const finished = waitGame(host, (state) => state.phase === "finished");
    assert.equal((await call(host, "game:control", { action: "next" })).ok, true);
    const board = (await finished).standings;
    assert.equal(board.length, 8);
    assert.ok(board.every((p) => p.score > 0));
    assert.equal(board[0].rank, 1);
  });
});

it("picks a validated quiz before opening each lobby", async () => {
  const directory = join(fixtureDir, "catalog");
  await mkdir(directory);
  const firstPath = join(directory, "first.json");
  const secondPath = join(directory, "second.json");
  const firstQuestion = { type: "true_false", text: "Opening question from the first set", answer: 0 };
  const secondQuestion = { ...firstQuestion, text: "Opening question from the second set" };
  const secondFile = JSON.stringify({ title: "Second quiz", questions: [secondQuestion, firstQuestion] });
  await writeFile(firstPath, JSON.stringify({ title: "First quiz", questions: [firstQuestion] }));
  await writeFile(secondPath, secondFile);
  await writeFile(join(directory, "invalid.json"), "{}");

  const server = createHttpServer();
  const realtime = attachRealtime(server, { hostKey, catalog: new QuizCatalog(directory, firstPath) });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    const url = `http://127.0.0.1:${address.port}`;
    const host = await client(url);
    const player = await client(url);
    assert.equal((await call(player, "quiz:list", {})).error.code, "UNAUTHORIZED");
    assert.equal((await call(host, "host:authorize", { hostKey })).ok, true);
    const list = await call(host, "quiz:list", {});
    assert.deepEqual(list.quizzes, [
      { id: "first.json", filename: "first.json", title: "First quiz", questionCount: 1 },
      { id: "second.json", filename: "second.json", title: "Second quiz", questionCount: 2 },
    ]);
    assert.equal(list.defaultId, "first.json");
    assert.deepEqual(list.issues.map((issue: { filename: string }) => issue.filename), ["invalid.json"]);
    assert.equal((await call(host, "room:current", {})).snapshot, null);

    // A previously listed set may have been removed while the host was deciding.
    await rm(secondPath);
    assert.equal((await call(host, "room:create", { quizId: "second.json" })).error.code, "QUIZ_UNAVAILABLE");
    assert.equal((await call(host, "room:create", { quizId: "invalid.json" })).error.code, "QUIZ_UNAVAILABLE");
    assert.equal((await call(host, "room:current", {})).snapshot, null);
    await writeFile(secondPath, secondFile);

    const firstLobby = waitGame(host, (state) => state.phase === "lobby");
    const first = await call(host, "room:create", { quizId: "second.json" });
    assert.equal(first.ok, true);
    assert.equal((await firstLobby).title, "Second quiz");
    assert.equal((await call(host, "room:create", { quizId: "first.json" })).ok, false);
    assert.equal((await call(player, "player:join", { roomCode: first.roomCode, nickname: "Player" })).ok, true);
    const round = waitGame(host, (state) => state.phase === "question");
    assert.equal((await call(host, "game:control", { action: "start" })).ok, true);
    const currentRound = (await round).round;
    assert.equal(currentRound?.text, secondQuestion.text);
    assert.equal(currentRound?.section, undefined);
    assert.equal((await call(host, "game:control", { action: "end" })).ok, true);
    assert.equal((await call(host, "room:close", {})).ok, true);

    const nextLobby = waitGame(host, (state) => state.phase === "lobby");
    assert.equal((await call(host, "room:create", { quizId: "first.json" })).ok, true);
    assert.equal((await nextLobby).title, "First quiz");
  } finally {
    await realtime.close();
  }
});

it("validates section titles, question lists and the combined question limit", () => {
  const question = { type: "true_false", text: "Ice floats on water.", answer: 0 };
  const quiz = (sections: unknown[]) => parseQuiz({ title: "Example", sections });
  assert.throws(() => quiz([{ title: " ", questions: [question] }]), /sections\[1\]\.title/);
  assert.throws(() => quiz([{ title: "Science", questions: [] }]), /sections\[1\]\.questions/);
  assert.throws(() => quiz([{ title: "Science", questions: Array(100).fill(question) },
    { title: "Fun Facts", questions: [question] }]), /100 questions in total/);
  assert.throws(() => parseQuiz({ title: "Example", questions: [question], sections: [] }), /either questions or sections/);
  assert.throws(() => quiz([{ title: "Buzzer", mode: "buzzer", questions: [question] }]), /sections\[1\]\.questions\[1\]\.answer/);
});

it("handles buzzer races, reconnects and steals in a mixed quiz", async () => {
  const host = await client();
  const cues: string[] = [];
  host.on("game:buzzer-cue", (cue: string) => cues.push(cue));
  assert.equal((await call(host, "host:authorize", { hostKey })).ok, true);
  const current = await call(host, "room:current", {});
  if (current.snapshot) assert.equal((await call(host, "room:close", {})).ok, true);
  const lobby = await call(host, "room:create", { quizId: "buzzer-demo.json" });
  assert.equal(lobby.ok, true);
  const { roomCode } = lobby;
  const players = await Promise.all([client(), client(), client()]);
  const seats = await Promise.all(players.map((socket, index) => call(socket, "player:join", { roomCode, nickname: `Buzzer Player ${index + 1}` })));
  assert.ok(seats.every((seat) => seat.ok));

  const regularReveal = waitGame(host, (view) => view.phase === "reveal", 7000);
  assert.equal((await call(host, "game:control", { action: "start" })).ok, true);
  assert.equal((await call(players[2], "game:answer", { roundId: 1, choice: 0 })).ok, true);
  const regularPoints = (await regularReveal).standings.find((player) => player.id === seats[2].playerId)?.score;
  assert.ok(regularPoints && regularPoints > 0);
  assert.equal((await call(host, "game:control", { action: "next" })).ok, true);

  const countdown = waitGame(host, ({ round }) => round?.mode === "buzzer" && round.buzzer.state === "countdown");
  const buzzerOpen = waitGame(host, ({ round }) => round?.mode === "buzzer" && round.buzzer.state === "open", 5000);
  assert.equal((await call(host, "game:control", { action: "next" })).ok, true);
  const initialRound = (await countdown).round;
  assert.ok(initialRound?.mode === "buzzer" && initialRound.buzzer.state === "countdown");
  assert.ok(initialRound.buzzer.remainingMs > 2500 && initialRound.buzzer.remainingMs <= 3000);
  assert.equal("answer" in initialRound.buzzer, false);
  const firstWindow = { roundId: initialRound.id, windowId: initialRound.windowId };
  assert.equal((await call(players[0], "game:buzz", firstWindow)).ok, false);
  assert.equal((await call(players[0], "game:answer", { roundId: initialRound.id, choice: 0 })).ok, false);
  await buzzerOpen;

  const locked = waitGame(host, ({ round }) => round?.mode === "buzzer" && round.buzzer.state === "answering");
  const race = await Promise.all(players.slice(0, 2).map((socket) => call(socket, "game:buzz", firstWindow)));
  assert.equal(race.filter((result) => result.ok).length, 1);
  const wonIndex = race[0].ok ? 0 : 1;
  const lostIndex = 1 - wonIndex;
  const winnerId = seats[wonIndex].playerId;
  const winningRound = (await locked).round;
  assert.ok(winningRound?.mode === "buzzer" && winningRound.buzzer.state === "answering");
  assert.equal(winningRound.buzzer.playerId, winnerId);

  players[wonIndex].close();
  players[wonIndex] = await client();
  const restoredTurn = waitGame(players[wonIndex], ({ round }) => round?.mode === "buzzer" && round.buzzer.state === "answering");
  const resumed = await call(players[wonIndex], "player:reconnect", { roomCode, token: seats[wonIndex].token });
  assert.equal(resumed.playerId, winnerId);
  assert.deepEqual((await restoredTurn).round, winningRound);
  assert.equal((await call(players[wonIndex], "game:buzzer-control", { ...firstWindow, action: "correct" })).error.code, "UNAUTHORIZED");

  const reopened = waitGame(host, ({ round }) => round?.mode === "buzzer" && round.windowId !== firstWindow.windowId);
  assert.equal((await call(host, "game:buzzer-control", { ...firstWindow, action: "incorrect" })).ok, true);
  const afterPenalty = await reopened;
  assert.equal(afterPenalty.standings.find((player) => player.id === winnerId)?.score, -500);
  assert.ok(afterPenalty.round?.mode === "buzzer" && afterPenalty.round.buzzer.state === "open");
  const secondWindow = { roundId: initialRound.id, windowId: afterPenalty.round.windowId };
  assert.equal((await call(host, "game:buzzer-control", { ...firstWindow, action: "incorrect" })).ok, false);
  assert.equal((await call(players[lostIndex], "game:buzz", firstWindow)).ok, false);
  assert.equal((await call(players[wonIndex], "game:buzz", secondWindow)).ok, false);
  assert.equal((await call(players[2], "game:buzz", secondWindow)).ok, true);
  const reopenedAfterPass = waitGame(host, ({ round }) => round?.mode === "buzzer" && round.windowId !== secondWindow.windowId);
  assert.equal((await call(host, "game:buzzer-control", { ...secondWindow, action: "pass" })).ok, true);

  const afterPass = await reopenedAfterPass;
  assert.ok(afterPass.round?.mode === "buzzer");
  const finalWindow = { roundId: initialRound.id, windowId: afterPass.round.windowId };
  assert.equal((await call(players[2], "game:buzz", finalWindow)).ok, false);
  assert.equal((await call(players[lostIndex], "game:buzz", finalWindow)).ok, true);
  const revealed = waitGame(host, ({ phase }) => phase === "reveal");
  assert.equal((await call(host, "game:buzzer-control", { ...finalWindow, action: "correct" })).ok, true);
  assert.equal((await call(host, "game:buzzer-control", { ...finalWindow, action: "correct" })).ok, false);
  const result = await revealed;
  assert.ok(result.round?.mode === "buzzer");
  assert.deepEqual(result.round.buzzer, { state: "revealed", answer: "Jupiter" });
  assert.equal(result.standings.find((p) => p.id === winnerId)?.score, -500);
  assert.equal(result.standings.find((p) => p.id === seats[lostIndex].playerId)?.score, 1000);
  assert.equal(result.standings.find((p) => p.id === seats[2].playerId)?.score, regularPoints);

  assert.equal((await call(host, "game:control", { action: "next" })).ok, true);
  assert.equal((await call(host, "game:control", { action: "next" })).ok, true);
  assert.equal((await call(host, "game:buzzer-control", { roundId: 3, windowId: 1, action: "reveal" })).ok, true);
  assert.equal((await call(host, "game:control", { action: "next" })).ok, true);
  const finished = waitGame(host, ({ phase }) => phase === "finished");
  assert.equal((await call(host, "game:control", { action: "next" })).ok, true);
  assert.deepEqual((await finished).standings, result.standings);
  assert.deepEqual(cues, ["buzz", "incorrect", "buzz", "buzz", "correct"]);
  assert.equal((await call(host, "room:close", {})).ok, true);
});

it("validates quiz fields and ranks equal scores together", () => {
  assert.throws(() => parseQuiz({ title: "Example", questions: [{ text: "Missing answer", options: ["A", "B"] }] }), /questions\[1\]\.answer/);
  const quiz = parseQuiz({
    title: "Tie",
    scoring: { timeLimit: 1, basePoints: 100, speedBonus: 0.5, streakBonus: 0.1 },
    questions: [{ type: "true_false", text: "A statement", answer: 0 }],
  });
  const game = new Game(quiz);
  game.control("start", 0, [{ id: "a", nickname: "A" }, { id: "b", nickname: "B" }]);
  game.answer("a", 1, 0, 500);
  game.answer("b", 1, 0, 500);
  assert.equal(game.advanceClock(999), false);
  assert.equal(game.advanceClock(1000), true);
  assert.deepEqual(game.view(1000, true).standings.map(({ rank, score }) => [rank, score]), [[1, 125], [1, 125]]);
});
