# QuizLAN

Host an offline quiz from your MacBook. Put the host screen on a TV or projector and let players join and answer from iPhone or Android browsers on the same Wi-Fi.

## Start a game

Use Node.js 22. Install dependencies once while you have internet access, then start the server.

```sh
npm ci
npm start
```

1. Open `http://localhost:3000/` on the MacBook. Share or mirror that window to the TV. Use **Fullscreen** if it helps.
2. Choose a **Question set**, then select **Open lobby**. Players scan the QR code, or open the displayed URL and type the six-digit room code. Each player chooses a nickname of up to 16 characters. Use **Mute music** on the host screen to silence the lobby track.
3. Check the roster and start the quiz. Players read the question on the TV and tap the matching letter and shape on their phones.
4. Let the timer run to reveal, then select **Show standings** and **Next**. Use **Pause**, **Resume**, or **Skip question** when needed.
5. At the end, the podium and full standings stay on screen until you select **Close game**.

The host view opens from the MacBook's loopback address. If a phone cannot reach the host, check that both devices are on the same regular Wi-Fi and that the macOS firewall allows incoming connections for Node. The terminal lists candidate LAN addresses when more than one is detected.

```sh
PORT=3001 npm start
QUIZLAN_HOST_IP=192.168.1.20 npm start
```

## Use your own questions

Copy [quizzes/sample.json](quizzes/sample.json) to a new `.json` file in `quizzes/` and edit the copy. Select **Refresh sets** on the host screen after adding or editing a file. Choose the set by its title and question count. After **Close game**, you can choose another set on the same server.

To preselect a quiz at startup, pass its path with `QUIZLAN_QUIZ`.

```sh
QUIZLAN_QUIZ=quizzes/my-quiz.json npm start
```

Each question needs text, an answer, and a type. Use `multiple_choice` with two to four options, or `true_false` with the default True and False options. `answer` is the zero-based index of the correct option. An optional `timeLimit` and `points` on each question override the quiz defaults. The picker shows validation errors beside the affected filenames. QuizLAN checks the selected file again when you open the lobby.

Use `sections` to group questions by category, as in the sample quiz. Each section has a `title` and its own `questions` list. To run 10 Science questions followed by 10 Fun Facts questions, put the Science section first and add 10 questions to each list. The host screen shows the section title during each question and its reveal. Question numbering and scores run across the whole quiz. For a quiz without categories, use a single top-level `questions` list.

### Buzzer rounds

Choose **Buzzer Demo** in the host picker to try a regular question followed by a buzzer section. To write your own, copy [quizzes/buzzer-demo.json](quizzes/buzzer-demo.json). Set `"mode": "buzzer"` on each buzzer section. Its questions take `text`, a written `answer`, and optional `points`. The answer appears on the TV at reveal. Keep the quiz file open privately if you need to check the answer while judging.

After the three-second countdown, the first valid tap received by QuizLAN wins the turn. The player speaks aloud and the host selects **Correct**, **Incorrect**, or **Pass**. A correct answer earns the full question value. A wrong answer deducts half that value and can take a player's score below zero. Passing leaves the score as it was. After an incorrect answer or a pass, players who haven't had a turn get a fresh chance to buzz. If nobody buzzes, select **Reveal answer** to move on.

The host screen ticks on each number of the 3–2–1 countdown and plays a cue for the winning buzz, a correct answer, and a wrong answer. If you reload during a game, select **Enable sound effects** to resume the cues.

The quiz can set `basePoints`, `timeLimit`, `speedBonus`, `streakBonus`, and `streakCap` under `scoring`. Correct answers earn base points, a speed bonus proportional to time remaining, and a capped bonus for the prior streak. A wrong or missed answer breaks a streak. A host skip leaves the scores and streaks as they were.

## Apartment rehearsal

1. With internet access, run `npm ci` once. On the MacBook, start the sample quiz and open the lobby on the TV.
2. Keep the MacBook and both phones on the same Wi-Fi. Disconnect the router's internet uplink and turn off cellular data on the phones. Keep Wi-Fi connected if the phones report that the network has no internet.
3. On an iPhone in Safari, scan the QR code. On an Android phone in Chrome, type the address and six-digit code. Confirm both names appear on the TV. Swap join methods if time allows.
4. Play a question. After answering, refresh one phone and briefly lock the other. Confirm each returns to the same player and keeps its score and accepted answer. Refresh the host tab and confirm it reopens the current game.
5. Run all ten questions with eight players. Confirm the choices are readable from every seat, the phone controls fit in portrait, and the podium and standings stay up until the host closes the game.

A full server restart ends the in-memory session. To recover the same player, reopen the same player URL in the same browser. An IP or port change creates a different browser origin.

## Development checks

```sh
npm run typecheck
npm test
npm run smoke
```

The test suite drives the real server through ten questions with eight simulated clients. It exercises room locking, player removal, pause/resume, deadline enforcement, duplicate answers, phone reconnect, host refresh, and final standings. The apartment rehearsal checks the physical phones and Wi-Fi separately.
