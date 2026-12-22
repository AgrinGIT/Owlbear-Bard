import { randomBytes } from "node:crypto";
import { unlinkSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const code = () => randomBytes(16).toString("hex");
const bindings = { OWNER: code(), LISTENER: code(), OWNER_SESSION: code(), LISTENER_SESSION: code() };
const emulator = new Miniflare({
  ...convertV4MiniflareOptions({
    modules: ["worker.mjs", "music-api.mjs", "audio-format.mjs"].map(path => ({ type: "ESModule", path })),
    compatibilityDate: "2026-08-22",
    host: "127.0.0.1", port: 8787, cf: false, bindings, r2Buckets: ["AUDIO"],
    assets: {
      directory: "dist", binding: "ASSETS",
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
    },
  }),
  resourcePersistencePath: ".wrangler/bard",
  logRequests: false,
});
const url = await emulator.ready;
url.hostname = "localhost";
const file = join(await mkdtemp(join(tmpdir(), "owlbear-bard-")), "access.txt");
await writeFile(file, `Owner  ${bindings.OWNER}\nListener  ${bindings.LISTENER}\n`, { mode: 0o600 });
process.once("exit", () => {
  try { unlinkSync(file); } catch { /* The temporary file may already be gone. */ }
});
console.log(`Owlbear Bard  ${url.origin}/?preview=1\nManifest  ${url.origin}/manifest.json\nTemporary access codes  ${file}`);
