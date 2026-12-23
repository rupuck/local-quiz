# QuizLAN

Offline quiz that runs from a MacBook and is played on phones over the same Wi-Fi. This milestone only covers launching the app and reaching the host and player pages over the LAN.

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

1. Connect the MacBook and both phones to the same Wi-Fi.
2. Run `npm start` and open `http://localhost:3000/` on the MacBook.
3. Type the player URL from the host page into each phone's browser.
4. Each phone should show "QuizLAN Player" and "Connected to the host at ...".

Other commands: `npm run build`, `npm run serve` (serve an existing build), `npm run typecheck`, `npm run smoke` (after a build).
