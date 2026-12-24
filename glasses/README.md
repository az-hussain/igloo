# Glasses channel (Even G2)

Served by the daemon (`daemon/glasses.js`) on `127.0.0.1:8790`. No build step.

    igloo glasses --reply-to <your number>      # create config and tokens
    igloo restart
    cloudflared tunnel --url http://127.0.0.1:8790
    igloo glasses --url https://<tunnel-host>   # print what to enter on the phone

**"Hey Even"**: enter the URL and token as a Custom Agent in the Even app.

**Lens app**: `npx @evenrealities/evenhub-cli qr --url "<app address>"`, then Scan QR
in the Even Hub tab. Swipe moves, tap selects, double-tap goes back or exits.
QR installs stop when the phone locks; a Beta build is the next step for all-day use.

**Conversation**: hold briefly (or tap when there's no list) and talk. It sends when you
pause, answers, then listens again for 10 seconds. Quiet, "that's all" or a double-tap ends it.

**Voice inside the app** needs whisper.cpp and a model:

    igloo glasses --whisper-model <path to ggml model>

A quick tunnel gets a new address each time it starts; use a named tunnel to keep one.
