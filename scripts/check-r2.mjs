// Run against the local emulator. Only remove objects created by this run.
import { readFile } from "node:fs/promises";
import { strict as assert } from "node:assert";
import { extname } from "node:path";

const [, , accessFile, ...samples] = process.argv;
if (!accessFile || !samples.length) throw new Error("Pass the temporary access file and paths to audio samples.");
const codes = (await readFile(accessFile, "utf8")).trim().split(/\s+/);
const origin = "http://localhost:8787";
async function api(status, path, cookie = "", method = "GET", extra = {}, body) {
  const response = await fetch(origin + "/api/" + path, {
    method, body, headers: { origin, cookie, "X-Bard": "1", ...extra }, redirect: "error",
  });
  assert.ok([status].flat().includes(response.status), method + " " + path + " returned " + response.status);
  return response;
}
async function login(code) {
  const result = await api(200, "session", "", "POST", { "X-Code": code });
  return result.headers.get("Set-Cookie").split(";")[0];
}

const owner = await login(codes[1]);
const listener = await login(codes[3]);
await api(401, "music");
await api(403, "music", listener);
await api(403, "music", owner, "GET", { origin: "https://example.org" });
const initial = await (await api(200, "music", owner)).json();
for (const file of samples) {
  const bytes = await readFile(file);
  const format = extname(file).slice(1);
  const fields = { "X-Name": "Test", "X-Format": format };
  const result = await (await api([200, 201], "music", owner, "POST", fields, bytes)).json();
  const path = "music/" + result.id;
  try {
    assert.equal((await (await api(200, "music", owner, "POST", fields, bytes)).json()).duplicate, true);
    await api(401, path);
    await api(403, path, listener, "DELETE");
    if (!result.duplicate) {
      const before = await (await api(200, "music", owner)).json();
      const addedAt = before.items.find(item => item.id === result.id)?.addedAt;
      assert.ok(Number.isSafeInteger(addedAt) && addedAt > 0);
      await api(200, path, owner, "PATCH", { "X-Name": "Updated", "X-Folder": encodeURIComponent("Музыка") });
      const { items } = await (await api(200, "music", owner)).json();
      const saved = items.find(item => item.id === result.id);
      assert.equal(saved?.folder, "Музыка");
      assert.equal(saved?.addedAt, addedAt);
    }
    const head = await api(200, path, listener, "HEAD");
    assert.equal(Number(head.headers.get("content-length")), bytes.length);
    assert.deepEqual(Buffer.from(await (await api(200, path, listener)).arrayBuffer()), bytes);
    for (const [range, start, end] of [["0-9", 0, 10], ["10-", 10, bytes.length], ["-8", bytes.length - 8, bytes.length]]) {
      const part = await api(206, path, listener, "GET", { Range: "bytes=" + range });
      assert.equal(part.headers.get("content-range"), `bytes ${start}-${end-1}/${bytes.length}`);
      assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(start, end));
    }
    await api(416, path, listener, "GET", { Range: "bytes=" + bytes.length + "-" });
    console.log(format, head.headers.get("Content-Type"), bytes.length, "bytes OK");
  } finally {
    if (!result.duplicate) {
      await api(200, path, owner, "DELETE");
      await api(404, path, listener);
    }
  }
}
assert.deepEqual(await (await api(200, "music", owner)).json(), initial);
console.log("Permissions, upload, reuse, metadata, playback, Range and cleanup OK");
