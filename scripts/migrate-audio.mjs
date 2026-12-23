import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const source = "http://localhost:8787";
function client(origin, send) {
  let cookie = "";
  async function api(path, method = "GET", headers = {}, body) {
    const response = await send(origin + "/api/" + path, {
      method, body, redirect: "error", headers: { Origin: origin, "X-Bard": "1", Cookie: cookie, ...headers },
    });
    if (!response.ok) throw new Error(`${method} ${origin}/api/${path.split("/")[0]} HTTP ${response.status}. Check access and quotas, then retry.`);
    return response;
  }
  return {
    api,
    async login(code) {
      const result = await api("session", "POST", { "X-Code": code });
      const value = result.headers.get("set-cookie");
      if (!value || !(await result.json()).owner) throw new Error("Owner access required.");
      cookie = value.split(";")[0];
    },
  };
}

// No cloud requests unless the caller explicitly supplies a trusted destination.
export async function migrate(localCode, target, send = fetch) {
  if (target && (!/^https:\/\/owlbear-bard\.[a-z0-9-]+\.workers\.dev$/.test(target.origin) ||
      !/^[a-f0-9]{64}$/.test(target.code))) throw new Error("Check Worker origin and owner code file.");
  const local = client(source, send);
  await local.login(localCode);
  const { items } = await (await local.api("music")).json();
  if (!target) return { files: items.length, bytes: items.reduce((n, item) => n + item.size, 0) };
  const cloud = client(target.origin, send);
  await cloud.login(target.code);
  let copied = 0;
  try {
    const existing = new Set((await (await cloud.api("music")).json()).items.map(item => item.id));
    const missing = items.filter(item => !existing.has(item.id));
    for (const item of missing) {
      if (!/^[a-f0-9]{64}$/.test(item.id)) throw new Error("Invalid source identifier.");
      const bytes = await (await local.api("music/" + item.id)).arrayBuffer();
      if (bytes.byteLength !== item.size || createHash("sha256").update(new Uint8Array(bytes)).digest("hex") !== item.id)
        throw new Error("Local audio does not match catalog.");
      const result = await cloud.api("music", "POST", {
        "X-Format": item.format, "X-Name": encodeURIComponent(item.name), "X-Folder": encodeURIComponent(item.folder),
      }, bytes);
      if ((await result.json()).id !== item.id) throw new Error("Cloud identifier mismatch.");
      copied++;
      if (copied % 20 === 0 && copied < missing.length) await new Promise(resolve => setTimeout(resolve, 61000));
    }
    return { copied, skipped: items.length - copied };
  } finally { await cloud.api("session", "DELETE"); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [accessFile, flag, origin, ownerFile] = process.argv.slice(2);
  if (!accessFile || (flag && (flag !== "--copy" || !origin || !ownerFile)))
    throw new Error("Usage: node scripts/migrate-audio.mjs access.txt [--copy https://owlbear-bard.SUBDOMAIN.workers.dev owner.txt]");
  const code = /^Owner\s+([a-f0-9]{32})$/m.exec(await readFile(accessFile, "utf8"))?.[1];
  if (!code) throw new Error("Invalid local access file.");
  const target = flag && { origin, code: (await readFile(ownerFile, "utf8")).trim() };
  console.log(await migrate(code, target));
}
