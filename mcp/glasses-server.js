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
  const text = !res.ok ? `Not shown: ${out.error}` : out.open ? "Done." : "Saved, but the glasses app isn't open right now.";
  return { isError: !res.ok, content: [{ type: "text", text }] };
}

server.tool(
  "show",
  "Set the main screen on the user's glasses, replacing whatever is there. For things to look at and work with, not for one-sentence answers. You send data and it's drawn for you. To update a screen, call it again with the full new content and the same title and kind.",
  {
    kind: z.enum(["text", "list", "stat", "chart", "agenda", "timer", "html"]).describe(
      "text: body. list: items. stat: one big value, with unit and detail. chart: points, plus an optional headline value. agenda: events, drawn as a timeline with names. timer: counts down minutes. html: anything the others can't do."
    ),
    title: z.string().describe("Short heading, e.g. 'Today'"),
    body: z.string().optional().describe("text: plain text"),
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
    value: z.string().optional().describe("stat: the big value, e.g. '$48k'. chart: headline value"),
    unit: z.string().optional().describe("stat: small text after the value"),
    detail: z.string().optional().describe("stat, chart: one supporting line, e.g. 'up 12% on last week'"),
    chart: z.enum(["line", "bar"]).optional().describe("chart: line for change over time, bar for comparing"),
    points: z.array(z.object({ label: z.string(), value: z.number() })).optional().describe("chart: oldest first, short labels, at most 40"),
    events: z
      .array(z.object({ title: z.string(), start: z.string().describe("HH:MM (24-hour) for today; ISO with the date for any other day"), end: z.string().optional() }))
      .optional()
      .describe("agenda: one day's events"),
    minutes: z.number().optional().describe("timer: how long to count down"),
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
  "Put one line at the bottom of the user's glasses without replacing the screen; it lights the lens. Only for something they'd want to be interrupted for. Texts and Slack messages already reach their glasses, so never repeat those.",
  { text: z.string().describe("One line, under 60 characters") },
  (body) => post("nudge", body)
);

await server.connect(new StdioServerTransport());
