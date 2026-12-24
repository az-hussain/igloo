#!/usr/bin/env node

/**
 * Direct connection to Superhuman's MCP server, for code that needs live
 * calendar data without a Claude turn. Reads only.
 *
 * Sign in once with `igloo superhuman`; tokens renew themselves and live in
 * .claude/superhuman.json (keep it out of git).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { readFileSync, writeFileSync, appendFileSync, renameSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import crypto from "node:crypto";

const SERVER = "https://mcp.mail.superhuman.com/mcp";
const CALLBACK = "http://127.0.0.1:8799/callback";
const SIGN_IN_MS = 30 * 60 * 1000;

const storePath = (home) => resolve(home, ".claude/superhuman.json");

export const superhumanReady = (home) => existsSync(storePath(home));

function provider(home, onSignIn) {
  const file = storePath(home);
  const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
  const save = (patch) => {
    writeFileSync(`${file}.tmp`, JSON.stringify({ ...load(), ...patch }, null, 2), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  const state = crypto.randomUUID();
  let verifier = "";
  return {
    redirectUrl: CALLBACK,
    clientMetadata: {
      client_name: "Glasses calendar",
      redirect_uris: [CALLBACK],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "openid email profile offline_access",
    },
    state: () => state,
    clientInformation: () => load().client,
    saveClientInformation: (client) => save({ client }),
    tokens: () => load().tokens,
    saveTokens: (tokens) => save({ tokens }),
    saveCodeVerifier: (v) => (verifier = v),
    codeVerifier: () => verifier,
    redirectToAuthorization(url) {
      if (!onSignIn) throw new Error("Superhuman needs a new sign-in: run `igloo superhuman`");
      onSignIn(url);
    },
  };
}

export async function signIn(home, onUrl) {
  const who = provider(home, onUrl);
  let server;
  const code = new Promise((ok, fail) => {
    server = createServer((req, res) => {
      const q = new URL(req.url, CALLBACK).searchParams;
      if (q.get("state") !== who.state()) return res.writeHead(400).end("Unexpected request");
      res.end(q.get("code") ? "Connected. You can close this tab." : "Sign-in was refused.");
      q.get("code") ? ok(q.get("code")) : fail(new Error(q.get("error") || "sign-in refused"));
    });
    server.on("error", fail);
    server.listen(8799, "127.0.0.1");
    setTimeout(() => fail(new Error("sign-in timed out")), SIGN_IN_MS).unref();
  });
  try {
    const scope = who.clientMetadata.scope;
    if ((await auth(who, { serverUrl: SERVER, scope })) === "AUTHORIZED") return;
    await auth(who, { serverUrl: SERVER, scope, authorizationCode: await code });
  } finally {
    code.catch(() => {});
    server.closeAllConnections();
    server.close();
  }
}

/** Call tools over one connection: withSuperhuman(home, async (call) => call("list_accounts")) */
export async function withSuperhuman(home, fn) {
  const client = new Client({ name: "glasses-calendar", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(SERVER), { authProvider: provider(home) }));
  try {
    return await fn(async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 20_000 });
      const text = (r.content || []).map((c) => c.text || "").join("\n");
      if (r.isError) throw new Error(`${name}: ${text.slice(0, 200)}`);
      if (r.structuredContent) return r.structuredContent;
      try { return JSON.parse(text); } catch { return text; }
    }, client);
  } finally {
    await client.close().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The home may be backed up to a remote, so keep the tokens out of git first
  const ignore = resolve(process.env.IGLOO_HOME, ".gitignore");
  const listed = existsSync(ignore) && readFileSync(ignore, "utf8").includes(".claude/superhuman.json");
  if (!listed) appendFileSync(ignore, "\n.claude/superhuman.json\n.claude/superhuman.json.tmp\n");
  await signIn(process.env.IGLOO_HOME, (url) => console.log(`Open this to sign in to Superhuman:\n\n${url}\n`));
  await withSuperhuman(process.env.IGLOO_HOME, (call) => call("list_accounts"));
  console.log("Superhuman is connected.");
}
