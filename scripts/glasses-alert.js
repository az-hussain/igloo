#!/usr/bin/env node

/**
 * Claude Code hook: tells the glasses when a coding agent is stuck on a question
 * or has finished a long job, and clears that once it moves on.
 *
 * Reads the hook's JSON on stdin. Address and token come from
 * ~/.config/igloo-glasses.json ({ "url", "token" }). Never blocks or fails the agent.
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

const LONG_JOB_MS = 2 * 60_000; // shorter than this, they're probably still watching

/** The repo's name, even from a worktree. */
function projectName(cwd) {
  try {
    const git = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, stdio: ["ignore", "pipe", "ignore"] });
    return basename(dirname(git.toString().trim()));
  } catch {
    return basename(cwd);
  }
}

async function main() {
  const { url, token } = JSON.parse(readFileSync(join(homedir(), ".config/igloo-glasses.json"), "utf8"));
  const event = JSON.parse(readFileSync(0, "utf8"));
  const session = String(event.session_id).replace(/[^\w-]/g, "");
  if (!session) return;
  const dir = join(tmpdir(), `igloo-glasses-${userInfo().uid}`);
  const file = join(dir, session);
  let state = {};
  try {
    state = JSON.parse(readFileSync(file, "utf8"));
  } catch {} // first event of this session
  const remember = (patch) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(Object.assign(state, patch)), { mode: 0o600 });
  };
  const send = (body) =>
    fetch(`${url}/glasses/alert`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ key: `agent:${session}`, ...body }),
      signal: AbortSignal.timeout(3000),
    });
  const raise = async (level, title, detail) => {
    remember({ raised: true });
    await send({ level, title: `${projectName(event.cwd)} agent ${title}`, detail });
  };
  const clear = async () => {
    if (!state.raised) return;
    remember({ raised: false });
    await send({ clear: true });
  };

  switch (event.hook_event_name) {
    case "UserPromptSubmit":
      remember({ startedAt: Date.now() });
      return clear();
    case "PreToolUse": // a question with choices
      return raise("needs", "has a question", event.tool_input?.questions?.[0]?.question);
    case "Notification":
      if (["permission_prompt", "elicitation_dialog"].includes(event.notification_type)) return raise("needs", "needs you", event.message);
      return;
    case "PostToolUse":
      return clear();
    case "Stop":
      if (state.startedAt && Date.now() - state.startedAt > LONG_JOB_MS) return raise("fyi", "finished");
      return clear();
    case "SessionEnd":
      await clear();
      return rmSync(file, { force: true });
  }
}

main().catch(() => {}).finally(() => process.exit(0));
