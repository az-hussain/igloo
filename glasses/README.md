# Glasses channel (Even G2)

Served by the daemon (`daemon/glasses.js`) on `127.0.0.1:8790`. No build step.

    igloo glasses --reply-to <your number>      # create config and tokens
    igloo restart
    cloudflared tunnel --url http://127.0.0.1:8790
    igloo glasses --url https://<tunnel-host>   # print what to enter on the phone

**"Hey Even"**: enter the URL and token as a Custom Agent in the Even app.

**Lens app**: `npx @evenrealities/evenhub-cli qr --url "<app address>"`, then Scan QR
in the Even Hub tab. It's voice only: tap or hold to talk, double-tap to stop or exit.
QR installs stop when the phone locks; a Beta build is the next step for all-day use.

**Home** shows time to the next meeting, a bar that burns down to it with later meetings
beside it, and today's open tasks. In the evening it looks ahead to the next day with meetings. Meetings come
straight from Superhuman (`igloo superhuman` to sign in; no Claude involved). For tasks, set
`tasksDir` in `.claude/glasses.json` to a folder of `YYYY-MM.md` files with `### YYYY-MM-DD` headings; only today's
heading counts, top task first.

**Two minutes before a meeting** the lens lights up with it, whatever was showing. If the app
doesn't confirm that within 10 seconds, the owner gets a text (`"remind": false` turns that off).

**Sleep**: each screen stays lit for a time the agent picks, then the lens goes blank.
Looking up brings back the last screen for 5 minutes, or until it's finished if the agent
marked it `ongoing`; after that, home.

**Handled without the agent**: "go home", "hide this", "keep this up", "more", "back".

**Conversation**: tap or hold briefly and talk. It sends when you
pause, answers, then listens again for 10 seconds. Quiet, "that's all" or a double-tap ends it.

**Voice inside the app** needs whisper.cpp and a model:

    igloo glasses --whisper-model <path to ggml model>

A quick tunnel gets a new address each time it starts; use a named tunnel to keep one.

## Battery

The app reports the battery level whenever it changes, and every five minutes, to `daemon/battery.log` in the agent's home. Each line has the seconds since the last one that the app ran (`allS`), the lens was lit (`litS`), the mic was on (`micS`) and tilt was read (`tiltS`). Say "turn off look up" or "turn on look up" to compare.

Ten seconds after the glasses come off, or go in the case, the lens goes dark and tilt isn't read. Meeting warnings go out as texts until they're back on.
