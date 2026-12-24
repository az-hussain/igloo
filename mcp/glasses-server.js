#!/usr/bin/env node

/**
 * Glasses MCP Server
 *
 * Lets the agent put a screen on the user's Even G2 glasses. Posts to the
 * daemon's glasses server (daemon/glasses.js), which holds the screen.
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

server.tool(
  "show",
  "Set the main screen on the user's glasses, replacing whatever is there. For things to look at and work with (lists, tasks, agendas, details), not for one-sentence answers. To update a screen, call it again with the full new content. The user can tap an item: items with `done` get toggled, others are opened.",
  {
    title: z.string().describe("Short heading, e.g. 'Today'"),
    body: z.string().optional().describe("Plain text, for screens that aren't a list"),
    items: z
      .array(
        z.object({
          id: z.string().describe("Stable id; keep it the same across updates"),
          text: z.string().describe("One line, ideally under 40 characters"),
          done: z.boolean().optional().describe("Set only on things that can be checked off"),
        })
      )
      .optional(),
  },
  async (screen) => {
    const res = await fetch(`http://127.0.0.1:${config.port || 8790}/glasses/screen`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.agentToken}` },
      body: JSON.stringify(screen),
    });
    const out = await res.json();
    if (!res.ok) return { isError: true, content: [{ type: "text", text: `Not shown: ${out.error}` }] };
    return { content: [{ type: "text", text: "On the lens." }] };
  }
);

await server.connect(new StdioServerTransport());
