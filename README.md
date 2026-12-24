# QuizLAN

Offline quiz that runs from a MacBook and is played on phones over the same Wi-Fi. So far this covers launching the app, reaching the host and player pages over the LAN, and the room/player-identity transport (see "Rooms and player identity" below).

## Install (once, needs internet)

Requires Node.js LTS (22 recommended, 20.19+ works) on the MacBook.

```sh
npm install
```

After this, nothing needs the internet.

## Launch

```sh
npm start
```

This builds the app and starts one local server that serves both pages:

- Host page: `http://localhost:3000/` (open on the MacBook). It shows the full player URL.
- Player page: `http://<macbook-ip>:3000/play` (open on phones).

Options:

```sh
PORT=3001 npm start                          # different port (default 3000)
QUIZLAN_HOST_IP=192.168.1.20 npm start       # override the address shown, for machines with several interfaces
```

The address is auto-picked from private IPv4 ranges (192.168.x.x, 10.x.x.x, 172.16-31.x.x), preferring `en0` (MacBook Wi-Fi). Virtual interfaces (VPN, Docker, bridges) are skipped. If several are found, the host page and terminal list them.

macOS may ask whether to allow Node to accept incoming connections. Choose Allow, because phones cannot connect otherwise. This project does not change firewall or router settings.

## Try it with two phones

Run this with the apartment Wi-Fi still connected, the internet (WAN) disconnected, and cellular data off on both phones.

1. While the MacBook still has internet, run `npm install` once.
2. Disconnect the router's internet (WAN) but keep the MacBook and both phones connected to the same Wi-Fi. If a phone warns that the network has no internet, stay connected.
3. Turn cellular data off on both phones.
4. Run `npm start` on the MacBook and open `http://localhost:3000/`.
5. Type the player URL shown on the host page into each phone's browser.
6. Each phone should show "QuizLAN Player" and "Connected to the host at ...".

Other commands: `npm run build`, `npm run serve` (serve an existing build), `npm run typecheck`, `npm run smoke` (after a build), `npm test` (build, then the room identity test).

## Rooms and player identity

The same server also speaks Socket.IO (same port, same origin) for rooms and player identity. Room state lives in memory only, so restarting the server clears all rooms.

- Host authorization: on start the server creates a random host key (or uses `QUIZLAN_HOST_KEY`, 16+ characters). `GET /api/host-key` returns it only to requests from the MacBook itself (loopback). A host connection sends `host:authorize` with that key before it may send `room:create`. The join code never grants host rights.
- Join: a player sends `player:join` with the six-digit room code (always a string, so leading zeroes are kept) and a nickname of 1-16 characters. The server replies with a player ID and an opaque session token. The player page keeps the token in `localStorage` (same origin) under `quizlan.session.v1`.
- Resume: after a refresh the player page sends `player:reconnect` with the room code and token. A valid token keeps the same player ID and roster entry. A nickname alone never reclaims a player; a taken nickname is rejected. A connection holds one player identity: it may resume its own identity again, but joining or resuming a different one is rejected.
- Snapshots: `room:snapshot` carries only the room code, phase, revision and roster (id, nickname, connected). Tokens and the host key are never included.
- Contract and validators: `shared/protocol.ts`.

The player page has a small join/resume form for exercising this in a browser. It is not the final lobby UI.

`npm test` starts the real server and drives it with independent Socket.IO clients on the same machine (`scripts/room-identity.test.ts`). It is a simulated test, not a physical phone run. `npm run test:room` runs it against an existing build.
