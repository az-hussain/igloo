#!/usr/bin/env node

/** igloo calendar: save Google's private calendar links, without showing them, and check what they add. */

import { createInterface } from "node:readline";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { readLink, loadLinks, fetchLink, parseCalendar, readCalendars } from "../daemon/calendar.js";

const home = process.env.IGLOO_HOME;
if (!home) throw new Error("IGLOO_HOME is not set; run this through `igloo calendar`");

function askHidden(question) {
  return new Promise((ok) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    rl._writeToOutput = () => {}; // don't echo the link
    rl.question("", (answer) => {
      ok(answer); // before close, which counts as an empty answer
      rl.close();
      process.stdout.write("\n");
    });
    rl.on("close", () => ok(""));
  });
}

const ignore = resolve(home, ".gitignore");
if (!existsSync(ignore) || !readFileSync(ignore, "utf8").includes(".claude/calendars.json")) appendFileSync(ignore, "\n.claude/calendars.json*\n");

const file = resolve(home, ".claude/calendars.json");
console.log("Google Calendar > Settings > your calendar > Integrate calendar > Secret address in iCal format.");
console.log("Paste one at a time. Nothing shows as you paste. Press Enter on an empty line when you're done.\n");
const [from, to] = [Date.now() - 7 * 86_400_000, Date.now() + 60 * 86_400_000];

for (;;) {
  const answer = await askHidden("Secret address: ");
  if (!answer.trim()) break;
  const link = readLink(answer);
  if (!link) {
    console.log("  That isn't a secret iCal address. It starts with https://calendar.google.com/calendar/ical/ and has \"private-\" in it.\n");
    continue;
  }
  try {
    const events = parseCalendar(await fetchLink(link.url), from, to, link.email);
    writeFileSync(`${file}.tmp`, JSON.stringify([...loadLinks(home).filter((l) => l.email !== link.email), link], null, 2) + "\n", { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    console.log(`  Saved ${link.email}: ${events.length} events from last week to two months out.`);
    const before = await readCalendars(home, from, to, { links: [] }).catch(() => null);
    const had = new Set(before?.events.map((e) => `${e.title}|${Date.parse(e.start)}`));
    const extra = events.filter((e) => before && !had.has(`${e.title}|${Date.parse(e.start)}`));
    if (before) console.log(extra.length ? `  New to Atlas:\n${extra.map((e) => `    ${e.start.slice(0, 10)}  ${e.title}`).join("\n")}\n` : "  Nothing here that Superhuman was missing.\n");
  } catch (e) {
    console.log(`  Not saved: ${e.message}\n`);
  }
}
console.log(`Linked: ${loadLinks(home).map((l) => l.email).join(", ") || "none"}`);
process.exit(0);
