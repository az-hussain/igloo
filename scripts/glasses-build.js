#!/usr/bin/env node

/**
 * igloo glasses-build --url <public https url> --version <x.y.z> [--out <folder>]
 *
 * Packs the lens app for Even Hub, so it installs on the phone instead of being
 * scanned. The build holds the address it calls and no token: the app asks for
 * that once, on the phone.
 */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { APP_MODULES } from "../daemon/glasses.js";

const CLI = "@evenrealities/evenhub-cli@0.3.2";
const code = resolve(import.meta.dirname, "..");
const { values } = parseArgs({ options: { url: { type: "string" }, version: { type: "string" }, out: { type: "string", default: "." } } });
if (!values.url || !/^\d+\.\d+\.\d+$/.test(values.version ?? "")) {
  console.error("Usage: igloo glasses-build --url https://<host> --version 1.0.0 [--out <folder>]");
  process.exit(2);
}
const { origin, protocol, hostname } = new URL(values.url);
if (protocol !== "https:") throw new Error("--url must be https");

const sdk = resolve(code, "daemon/node_modules/@evenrealities/even_hub_sdk");
const { version: sdkVersion } = JSON.parse(readFileSync(resolve(sdk, "package.json"), "utf8"));
const manifest = {
  package_id: hostname.split(".").reverse().join("."),
  edition: "202601",
  name: "Atlas",
  version: values.version,
  min_sdk_version: sdkVersion,
  entrypoint: "index.html",
  permissions: [
    { name: "network", desc: "Talks to your own agent on your own computer.", whitelist: [origin] },
    { name: "g2-microphone", desc: "Hears what you ask, only while the circle shows on the lens." },
  ],
  supported_languages: ["en"],
};

const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(resolve(tmpdir(), "atlas-build-"));
try {
  for (const f of APP_MODULES) cpSync(resolve(code, `glasses/${f}.js`), resolve(dir, `${f}.js`));
  cpSync(resolve(sdk, "dist/index.js"), resolve(dir, "sdk.js"));
  const page = readFileSync(resolve(code, "glasses/index.html"), "utf8");
  writeFileSync(resolve(dir, "index.html"), page.replace("<title>", `<meta name="host" content="${origin}">\n<title>`));
  writeFileSync(resolve(out, "app.json"), JSON.stringify(manifest, null, 2) + "\n");
  const file = resolve(out, `atlas-${values.version}.ehpk`);
  execFileSync("npx", ["-y", "-p", CLI, "evenhub", "pack", resolve(out, "app.json"), dir, "--sdk-ver", sdkVersion, "-o", file], { stdio: "inherit" });
  console.log(`\nIn ${out}, signed in with \`evenhub login\`:`);
  console.log(`  first time:  evenhub create ${file} --name Atlas --tagline "Your agent on the lens"`);
  console.log(`  after that:  evenhub upload ${file} -m "<what changed>"`);
  console.log(`  then:        evenhub promote ${values.version} --to beta`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
