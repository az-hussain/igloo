#!/usr/bin/env node

/**
 * igloo glasses [--reply-to <handle>] [--whisper-model <path>]
 *
 * Creates or updates .claude/glasses.json and prints what to enter on the phone.
 * With --url <public https url>, prints the ready-to-use pairing addresses.
 */

import { readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import crypto from "node:crypto";

const { values } = parseArgs({
  options: {
    "reply-to": { type: "string" },
    "whisper-model": { type: "string" },
    owner: { type: "string" },
    url: { type: "string" },
  },
});

const home = process.env.IGLOO_HOME;
if (!home) throw new Error("IGLOO_HOME is not set; run this through `igloo glasses`");
const file = resolve(home, ".claude/glasses.json");
const isNew = !existsSync(file);
const config = isNew
  ? {
      enabled: true,
      port: 8790,
      owner: "azhar",
      token: crypto.randomBytes(32).toString("base64url"),
      agentToken: crypto.randomBytes(32).toString("base64url"),
    }
  : JSON.parse(readFileSync(file, "utf8"));

// Narrow ones: coding agents may only raise alerts, the iPhone button may only start and stop the mic
config.alertToken ??= crypto.randomBytes(32).toString("base64url");
config.pressToken ??= crypto.randomBytes(32).toString("base64url");
if (values.owner) config.owner = values.owner;
if (values["reply-to"]) config.replyTo = values["reply-to"];
if (values["whisper-model"]) config.whisperModel = resolve(values["whisper-model"]);

writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
chmodSync(file, 0o600);

console.log(`${isNew ? "Created" : "Updated"} ${file}`);
console.log(`  Late answers by text: ${config.replyTo || "off (set --reply-to <your number>)"}`);
console.log(`  Voice in the app:     ${config.whisperModel || "off (set --whisper-model <path>)"}`);
if (values.url) {
  const base = new URL(values.url).origin;
  console.log(`\nEven app > Even AI > Settings > Agent configuration > Custom agent`);
  console.log(`  URL:   ${base}/v1/chat/completions`);
  console.log(`  Token: ${config.token}`);
  console.log(`\nGlasses app (contains your token, keep it private):`);
  console.log(`  ${base}/app/?t=${config.token}`);
  console.log(`\niPhone Action button, a Shortcut with one "Get Contents of URL" step (also private):`);
  console.log(`  ${base}/glasses/press/${config.pressToken}`);
} else {
  console.log(`\nRestart the daemon, start a tunnel to 127.0.0.1:${config.port}, then run:`);
  console.log(`  igloo glasses --url https://<tunnel-host>`);
}
