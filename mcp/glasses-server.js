#!/usr/bin/env node

/**
 * Glasses MCP Server
 *
 * Lets the agent put things on the user's Even G2 glasses. Posts to the
 * daemon's glasses server (daemon/glasses.js), which holds the state.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const config = JSON.parse(
  readFileSync(resolve(process.env.IGLOO_HOME, ".claude/glasses.json"), "utf8")
);

const server = new McpServer({ name: "glasses", version: "1.0.0" });

async function post(path, body) {
  const res = await fetch(`http://127.0.0.1:${config.port || 8790}/glasses/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.agentToken}` },
    body: JSON.stringify(body),
  });
  const out = await res.json();
  if (res.ok && out.text) return { content: [{ type: "text", text: out.text }] };
  const text = !res.ok ? `Not shown: ${out.error}` : out.open ? "Done." : "Saved, but the glasses app isn't open right now.";
  if (out.showing) return { content: [{ type: "text", text: `${text} It shows:\n${out.showing}` }] };
  return { isError: !res.ok, content: [{ type: "text", text }] };
}

const points = z.array(z.object({ label: z.string(), value: z.number() })).optional()
  .describe("chart: oldest first for line and bar, short labels, at most 40. donut and ranked sort themselves");
const chart = z.enum(["line", "bar", "stacked", "donut", "ranked"]).optional()
  .describe("Required for a chart. line for change over time only, bar for comparing categories, counts by status or a few days, stacked for a total and its parts per label, donut for shares of a whole, ranked for biggest first with longer names (up to 5 show)");
const value = z.string().optional().describe("stat: the big value, e.g. '$48k'. chart: headline value. goal: how much so far, e.g. '$720k'");
const unit = z.string().optional().describe("stat, goal: small text after the value, e.g. 'of $1M'. chart: what the points are in, '$' or 'h'");
const detail = z.string().optional().describe("stat, chart, goal: one supporting line, e.g. 'up 12% on last week'");
const percent = z.number().optional().describe("goal: percent done, e.g. 72");
const previous = z.array(z.number()).optional().describe("line chart: the same days last time, drawn faintly behind");
const previousLabel = z.string().optional().describe("line chart: name for previous, e.g. 'last wk'");
const labels = z.array(z.string()).optional().describe("chart with series: the shared labels along the bottom, e.g. days");
const series = z.array(z.object({ name: z.string(), values: z.array(z.number()) })).optional()
  .describe("Several named series over the same labels, instead of points: line takes 2 or 3 (a line may stop early), bar takes 2 (up to 7 labels, e.g. planned vs actual), stacked takes 2 or 3 (up to 12 labels). Most important first. Only for the same unit and similar sizes; otherwise use pair");
const half = z.object({ kind: z.enum(["stat", "chart", "goal"]), title: z.string(), value, unit, detail, percent, chart, points, previous, labels, series }).optional();

server.tool(
  "show",
  "Set the main screen on the user's glasses, replacing whatever is there. For things to look at and work with, not for one-sentence answers. You send data and it's drawn for you. To update a screen, call it again with the full new content and the same title and kind.",
  {
    kind: z.enum(["text", "list", "stat", "stats", "chart", "goal", "pair", "agenda", "timer", "weather", "steps", "sets", "confirm", "html"]).describe(
      "text: body. list: items. stat: one big value, with unit and detail. stats: two to four values. chart: points, plus an optional headline value. goal: a ring showing percent done. pair: two of stat, chart and goal side by side, when seeing them together matters. steps: instructions, one big step at a time. sets: a workout, one round at a time: one exercise or a superset of two, what to lift, last time's numbers and the rest between rounds. confirm: something waiting for their yes before you do it. agenda: events, drawn as a timeline with names. timer: counts down minutes in the corner, without replacing the screen, and lights the lens when done. weather: now and the next 12 hours for place; the forecast is looked up for you and comes back with the result, so don't search first. html: anything the others can't do."
    ),
    title: z.string().describe("Short heading, e.g. 'Today'"),
    body: z.string().optional().describe("text: plain text. confirm: exactly what will happen, or every word of the message"),
    items: z
      .array(
        z.object({
          id: z.string().describe("Stable id; keep it the same across updates"),
          text: z.string().describe("One line, ideally under 40 characters"),
          done: z.boolean().optional().describe("Set only on things that can be checked off"),
        })
      )
      .optional()
      .describe("list: shown numbered, six at a time; they can say 'more'"),
    value, unit, detail, percent, chart, points, previous, previousLabel, labels, series,
    stats: z.array(z.object({ label: z.string(), value: z.string(), detail: z.string().optional() })).optional().describe("stats: two to four, short; detail is a word or two"),
    left: half.describe("pair: left half"),
    right: half.describe("pair: right half"),
    steps: z.array(z.string()).optional().describe("steps: one instruction each, ideally under 60 characters. They say 'next' and 'back'"),
    step: z.number().int().optional().describe("steps: which to show, from 1. Leave out to stay where they are"),
    exercises: z.array(z.object({
      name: z.string().describe("Short, e.g. 'Incline press'"),
      weight: z.string().optional().describe("e.g. '40'; leave out for bodyweight"),
      reps: z.string().describe("The target, e.g. '8' or '60s'"),
      last: z.string().optional().describe("What they did last time, e.g. '40 × 8, 8, 7'"),
    })).optional().describe("sets: one, or two done back to back"),
    round: z.number().int().optional().describe("sets: the round they're about to do, from 1"),
    rounds: z.number().int().optional().describe("sets: rounds in all"),
    rest: z.number().optional().describe("sets: seconds of rest before this round. Counts down on the screen and lights the lens when it's over, so don't start a timer too. Leave it out when only fixing a detail"),
    next: z.string().optional().describe("sets: what comes after this, e.g. 'Shoulder press + row'"),
    events: z
      .array(z.object({ title: z.string(), start: z.string().describe("HH:MM (24-hour) for today; ISO with the date for any other day"), end: z.string().optional() }))
      .optional()
      .describe("agenda: one day's events"),
    place: z.string().optional().describe("weather: a city, never an address. Add the full state or country name if it's ambiguous, e.g. 'Portland, Maine'"),
    minutes: z.number().optional().describe("timer: how long to count down, named by title. 0 stops it"),
    html: z.string().optional().describe(
      "html: body markup with inline styles for a 576x228 px black canvas. It can't page itself, so if there's more, say so on it and show the next part when they ask. Shown in shades of green, so use white and greys, big type (20px or more) and few elements. No scripts, network or external files; inline SVG works."
    ),
    stay: z.number().optional().describe("Seconds it stays lit before going dark; default 20"),
    ongoing: z.boolean().optional().describe("True if they'll look at it again while doing something, like a shopping list. It then comes back on every look up until finished"),
    keep: z.boolean().optional().describe("True only if they asked for it to stay lit until they say otherwise"),
  },
  (screen) => post("screen", screen)
);

server.tool("home", "Clear the main screen and go back to the home screen, for when they're done with what's up.", {}, () => post("home", {}));

server.tool(
  "nudge",
  "Leave an alert on the user's glasses. Texts and Slack messages already reach their glasses, so never repeat those.",
  {
    level: z.enum(["needs", "fyi"]).describe("needs: something is stuck until they act; lights the lens and stays until handled. fyi: nothing to do; waits quietly for their next look up and goes once seen"),
    title: z.string().describe("Under 45 characters, e.g. 'Rippling needs your approval'"),
    detail: z.string().optional().describe("One more line, under 50 characters"),
  },
  (body) => post("nudge", body)
);

server.tool(
  "review",
  "Put a review they'll answer in bulk (email, agenda) on the user's glasses, to go through when they choose. It shows as one quiet line until they ask for it. Send it after texting them the same review.",
  {
    title: z.string().describe("'Email review' or 'Agenda review'; the same title replaces the last one"),
    needs: z.array(z.string()).describe("What needs their answer, most important first, each ideally under 45 characters. Numbered from 1"),
    rest: z.array(z.string()).optional().describe("Already handled or just to know. Numbered on from needs, shown when they say 'more'"),
  },
  (body) => post("review", body)
);

server.tool(
  "review_done",
  "Take a review off the user's glasses once they've answered it, wherever they answered.",
  { title: z.string() },
  (body) => post("review-done", body)
);

server.tool(
  "calendar",
  "Every event on the user's calendars between two days: the way to read their schedule, from texts, routines or the glasses. Superhuman's list leaves out events Google made from emails (flights, movies, restaurants, hotels), so check here before offering to add one. Read only: to change an event, use Superhuman with the id shown, or find it there first.",
  { start: z.string().describe("First day, YYYY-MM-DD"), end: z.string().optional().describe("Last day, YYYY-MM-DD; leave out for one day") },
  (body) => post("calendar", body)
);

await server.connect(new StdioServerTransport());
