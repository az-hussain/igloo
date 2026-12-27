# Glasses channel (Even G2)

Served by the daemon (`daemon/glasses.js`) on `127.0.0.1:8790`. No build step.

    igloo glasses --reply-to <your number>      # create config and tokens
    igloo restart
    cloudflared tunnel --url http://127.0.0.1:8790
    igloo glasses --url https://<tunnel-host>   # print what to enter on the phone

**"Hey Even"**: enter the URL and token as a Custom Agent in the Even app.

**Lens app**: `npx @evenrealities/evenhub-cli qr --url "<app address>"`, then Scan QR
in the Even Hub tab. It's voice only.
A QR install can stop when the phone locks, so for all-day use install it from Even Hub:

    igloo glasses-build --url https://<your host> --version 1.0.0 --out <folder>

It prints the upload commands. Promote the build to beta and add yourself as a tester (accept the emailed
invitation), then on the phone: Even app > Me > Beta tester > Install. The build has no token in it. The first time,
paste the token, or the whole `/app/?t=` address, into the app's page on the phone. The build carries its own copy
of `glasses/`, so changes there need a new version; changes on the Mac don't.

**Home** shows time to the next meeting, a bar that burns down to it with later meetings
beside it, and today's open tasks. In the evening it looks ahead to the next day with meetings. Meetings come from
Google's private calendar links (`igloo calendar`), which have every event, with Superhuman (`igloo superhuman` to sign in)
for other calendars and as a fallback. No Claude involved. For tasks, set
`tasksDir` in `.claude/glasses.json` to a folder of `YYYY-MM.md` files with `### YYYY-MM-DD` headings; only today's
heading counts, top task first.

**Touch**: tap to talk, tap again to send. A tap also clears a meeting or timer covering the lens.
Hold to talk with pauses as long as you like. Double-tap while it's listening stops that and
leaves the screen up; otherwise it puts the lens to sleep. Swipe turns pages.

**Alerts** follow fixed rules, no Claude involved, and are kept in `daemon/glasses-alerts.json`:

| Level | What | Behaviour |
| --- | --- | --- |
| Takes over | a meeting in two minutes, a finished timer | covers the lens until tapped |
| Needs you | an agent stuck on a question | lights the lens, stays on home until handled or cleared |
| Just so you know | reviews, finished jobs | waits for the next look up, goes once seen for 3 seconds |

If the app doesn't confirm a takeover within 10 seconds, the owner gets a text (`"remind": false` turns that off).

**Workouts** use the `sets` screen: one round of one or two exercises, last time's numbers and the rest between.
The lens lights when rest is over. The agent logs each set with `igloo workouts`, in `memory/<owner>/workouts.csv`.

**Coding agents** raise alerts through `scripts/glasses-alert.js`, a Claude Code hook. It reads
`~/.config/igloo-glasses.json` (`{ "url": "http://127.0.0.1:8790", "token": <alertToken> }`).

**Weather** comes from Open-Meteo, looked up by the daemon. It is sent a city name and nothing else.

**Sleep**: each screen stays lit for a time the agent picks, then the lens goes blank.
Looking up brings back the last screen for 5 minutes, or until it's finished if the agent
marked it `ongoing`; after that, home.

**Handled without the agent**: "go home", "hide this", "keep this up", "more", "back",
"show alerts", "clear 2", "clear all", "what did I miss", "stop the timer", "show the review".

**Chat** is the two lines at the bottom: the end of what you're saying, then his reply. It never covers home
or a screen. A reply that doesn't fit ends in "more": swipe down or say "more" to go through the rest of the
screen, then the rest of the reply. "Back" goes up again. "Chat" opens the last reply from the start, any time.
A reply goes once it's been seen and the lens goes dark.

**Conversation**: it sends after a 1.5 second pause, answers, then listens again for 10 seconds. Keep
talking after it sends and the rest joins the same request. Quiet, "that's all" or a double-tap ends it.
A circle on the lens always means the mic is on. Work longer than 15 seconds goes on with the lens
dark, and the answer lights it.

**iPhone Action button**: `igloo glasses --url` prints an address for a one-step Shortcut ("Get Contents
of URL"). Press to talk, press again to send.

**Voice inside the app** needs whisper.cpp and a model:

    igloo glasses --whisper-model <path to ggml model>

`ggml-large-v3-turbo.bin` is a good one: about 2 GB of memory, kept loaded while the daemon runs. Names on
their calendar and task list are given to it so it spells them right; add others as `"names": ["..."]` in
`.claude/glasses.json`.

A quick tunnel gets a new address each time it starts; use a named tunnel to keep one.

## Battery

The app reports the battery level whenever it changes, and every five minutes, to `daemon/battery.log` in the agent's home. Each line has the seconds since the last one that the app ran (`allS`), the lens was lit (`litS`), the mic was on (`micS`) and tilt was read (`tiltS`), and how many readings came in (`reads`). Say "turn off look up" or "turn on look up" to compare.

Ten seconds after the glasses go in the case, the lens goes dark and tilt isn't read. Meeting warnings go out as texts until they're out again.

The glasses' own "not worn" is often wrong, so it's logged but not used. After half an hour without any movement they may be on a table, so meeting warnings show on the lens and go out as texts too.

Tilt readings often stop for a while, probably because the glasses pause them while a head is still, and come back on their own. Switching them off and on doesn't help. The resting tilt is kept through a pause, so the lift that ends one still counts. Each pause over 5 seconds logs a `GLASSES STALL` line when it ends: how long it was, and the longest the phone had paused the whole app (`frozenMs`).
