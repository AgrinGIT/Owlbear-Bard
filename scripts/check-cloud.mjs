import { migrate } from "./migrate-audio.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const config = JSON.parse(await readFile("wrangler.cloud.jsonc", "utf8"));
assert.equal(config.preview_urls, false);
assert.equal(config.assets.run_worker_first, true);
assert.deepEqual(config.secrets.required, ["BARD_OWNERS"]);
assert.deepEqual(config.migrations[0].new_sqlite_classes, ["BardControl"]);
const digest = value => createHash("sha256").update(value).digest("hex");
const codes = Array.from({ length: 3 }, () => randomBytes(32).toString("hex"));
const owners = codes.map((code, i) => ({ user: i < 2 ? "one" : "two", library: "lib" + i, digest: digest(code) }));
const origin = "https://owlbear-bard.emulated.workers.dev";
// Minimal mono PCM. Vary a sample to produce distinct content IDs.
function wav(value) {
  const bytes = Buffer.from("524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461020000000000", "hex");
  bytes[44] = value;
  return bytes;
}
const size = wav(0).length;
const workerSource = await readFile(config.main, "utf8");
function options(bindings, bucket = true, time) {
  const rate = config.ratelimits[0];
  const control = config.durable_objects.bindings[0];
  return {
    ...convertV4MiniflareOptions({
      modules: [config.main, "cloud-catalog.mjs", "worker.mjs", "music-api.mjs", "audio-format.mjs"]
        .map(path => path === config.main && time
          ? { type: "ESModule", path, contents: "Date.now = () => " + time + ";\n" + workerSource }
          : { type: "ESModule", path }),
      compatibilityDate: config.compatibility_date, host: "127.0.0.1", port: 0, cf: false,
      bindings, r2Buckets: bucket ? [config.r2_buckets[0].binding] : [],
      durableObjects: { [control.name]: { className: control.class_name, useSQLite: true } },
      ratelimits: { [rate.name]: { namespace_id: rate.namespace_id, simple: rate.simple } },
      assets: { directory: config.assets.directory, binding: config.assets.binding,
        routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    }), logRequests: false,
  };
}
const emulator = (...args) => new Miniflare(options(...args));

let mf;
async function api(expected, path, cookie = "", method = "GET", headers = {}, body) {
  const response = await mf.dispatchFetch(origin + "/api/" + path, {
    method, body, headers: { Origin: origin, Cookie: cookie, "X-Bard": "1", ...headers },
  });
  assert.ok([expected].flat().includes(response.status), `${method} ${path} -> ${response.status}, expected ${expected}`);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  assert.match(response.headers.get("cache-control"), /no-store/);
  return response;
}
const auth = (code, expected = 200) => api(expected, "session", "", "POST", { "X-Code": code });
function cookie(result, listener = false) {
  const value = result.headers.get("set-cookie");
  for (const flag of ["Secure", "HttpOnly", "Partitioned", "Path=/", "SameSite=None", listener ? "Max-Age=7776000" : "Max-Age=2592000"])
    assert.ok(value.includes(flag));
  return value.split(";")[0];
}
const fields = { "X-Format": "wav", "X-Name": "Track", "X-Folder": "Rain" };
const upload = (who, n, expected = 201) => api(expected, "music", who, "POST", fields, wav(n));
const catalog = async who => (await api(200, "music", who)).json();
const invite = async (who, file) => (await api(201, "invites", who, "POST",
  { "X-Files": file, "X-Label": encodeURIComponent("Друг") })).json();
const bindings = {
  BARD_OWNERS: JSON.stringify(owners), BARD_BYTES_LIBRARY: size * 2,
  BARD_BYTES_USER: size * 3, BARD_BYTES_INSTALLATION: size * 4,
};
mf = emulator(bindings);
try {
  const manifest = await mf.dispatchFetch(origin + "/manifest.json");
  assert.equal((await manifest.json()).name, "Owlbear Bard");
  await api(401, "music", "", "GET", { "X-Role": "GM", "X-Room": "lib0" });
  await api(403, "session", "", "POST", { Origin: "https://outside.test" });
  await api(403, "session", "", "POST", { "X-Bard": "" });
  await auth("invalid", 401);
  const [a, b, c] = await Promise.all(codes.map(async code => cookie(await auth(code))));
  await api(415, "music", a, "POST", fields, Buffer.from("not audio"));
  await api(413, "music", a, "POST", fields);
  const id = digest(wav(1)), track = "music/" + id;
  assert.equal((await (await upload(a, 1)).json()).id, id);
  assert.equal((await (await upload(a, 1, 200)).json()).duplicate, true);
  assert.equal((await catalog(a)).used, size);
  assert.equal((await catalog(b)).items.length, 0);
  await api(404, track, b);
  await api(404, track, b, "DELETE");
  await api(404, "invites", b, "POST", { "X-Files": id, "X-Label": "test" });
  await api(200, track, a, "PATCH", { ...fields, "X-Name": "Renamed" });
  assert.equal((await catalog(a)).items[0].name, "Renamed");
  const { code } = await invite(a, id);
  const attempts = await Promise.all([auth(code, [200, 401]), auth(code, [200, 401])]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 401]);
  const listener = cookie(attempts.find(r => r.ok), true);
  await api(403, "music", listener);
  await api(403, "invites", listener);
  await upload(listener, 2, 403);
  for (const method of ["PATCH", "DELETE"]) await api(403, track, listener, method, fields);
  const partial = await api(206, track, listener, "GET", { Range: "bytes=2-5" });
  assert.equal(partial.headers.get("content-range"), "bytes 2-5/" + size);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), wav(1).subarray(2, 6));
  await api(416, track, listener, "GET", { Range: "bytes=999-" });
  assert.equal((await api(200, track, listener, "HEAD")).headers.get("content-length"), String(size));
  console.log("Cloud OK: manifest, sessions, origin, isolation, formats, deduplication, invitation race, ACL, Range");

  const results = await Promise.all([2, 3, 4].map(n => upload(a, n, [201, 409])));
  assert.equal(results.filter(result => result.ok).length, 1);
  const full = await catalog(a);
  assert.equal(full.used, size * 2);
  assert.equal(full.warning, true);
  await api(404, "music/" + full.items.find(item => item.id !== id).id, listener);
  await upload(a, 9, 409);
  await upload(b, 1);
  await upload(b, 9, 409);
  await upload(c, 1);
  await upload(c, 9, 409);
  assert.equal((await (await mf.getR2Bucket("AUDIO")).list()).objects.length, 4);
  await api(200, track, a, "DELETE");
  await upload(a, 1);
  await api(404, track, listener);
  const [grant] = await (await api(200, "invites", a)).json();
  assert.equal(grant.label, "Друг");
  assert.ok(grant.claimed && !grant.digest && !grant.code);
  await api(404, "invites/" + grant.id, c, "DELETE");
  await api(200, "invites/" + grant.id, a, "DELETE");
  await api(401, track, listener);
  const another = await invite(a, id);
  const guest = cookie(await auth(another.code), true);
  await api(200, "session", guest, "DELETE");
  await api(401, track, guest);
  assert.deepEqual(await (await api(200, "invites", a)).json(), []);
  await api(200, "session", a, "DELETE");
  await api(401, track, a);
  let limited = false;
  for (let i = 0; i < 18 && !limited; i++) limited = (await auth("wrong", [401, 429])).status === 429;
  assert.ok(limited);
  console.log("Cloud OK: concurrent writes, three budgets, warning, immutable grants, revocation, logout, throttling");
} finally { await mf.dispose(); }

mf = emulator(bindings, false);
try {
  const owner = cookie(await auth(codes[0]));
  await upload(owner, 1, 503);
  await upload(owner, 1, 503);
  const pending = await catalog(owner);
  assert.equal(pending.used, size);
  assert.equal(pending.reserved, 1);
  assert.deepEqual(pending.items, []);
  await api(404, "music/" + digest(wav(1)), owner);
} finally { await mf.dispose(); }
mf = emulator({});
try {
  await auth(codes[0], 503);
  console.log("Cloud OK: fail closed without secret, failed R2 write remains charged exactly once");
} finally { await mf.dispose(); }

// Use independent Miniflare instances for the legacy loopback API and the cloud API.
const localBindings = Object.fromEntries(["OWNER", "LISTENER", "OWNER_SESSION", "LISTENER_SESSION"]
  .map(key => [key, randomBytes(16).toString("hex")]));
const local = new Miniflare({
  ...convertV4MiniflareOptions({
    modules: ["worker.mjs", "music-api.mjs", "audio-format.mjs"].map(path => ({ type: "ESModule", path })),
    compatibilityDate: config.compatibility_date, host: "127.0.0.1", port: 0, cf: false,
    bindings: localBindings, r2Buckets: ["AUDIO"],
  }), logRequests: false,
});
mf = emulator(bindings);
try {
  const loopback = "http://localhost:8787";
  const send = (url, init) => {
    assert.equal(init.redirect, "error");
    const host = new URL(url).origin;
    assert.ok(host === origin || host === loopback);
    return (host === origin ? mf : local).dispatchFetch(url, init);
  };
  const start = await local.dispatchFetch(loopback + "/api/session", {
    method: "POST", headers: { "X-Bard": "1", "X-Code": localBindings.OWNER },
  });
  const result = await local.dispatchFetch(loopback + "/api/music", {
    method: "POST", body: wav(5), headers: {
      ...fields, "X-Bard": "1", "X-Name": encodeURIComponent("Дождь"),
      Cookie: start.headers.get("set-cookie").split(";")[0],
    },
  });
  assert.equal(result.status, 201);
  const copy = target => migrate(localBindings.OWNER, target, send);
  await assert.rejects(copy({ origin: "http://untrusted.test", code: codes[0] }), /Check Worker/);
  assert.deepEqual(await copy(), { files: 1, bytes: size });
  const target = { origin, code: codes[0] };
  assert.deepEqual(await copy(target), { copied: 1, skipped: 0 });
  assert.deepEqual(await copy(target), { copied: 0, skipped: 1 });
  const owner = cookie(await auth(codes[0]));
  const [item] = (await catalog(owner)).items;
  assert.equal(item.name, "Дождь");
  assert.equal(item.folder, "Rain");
  assert.equal(item.id, digest(wav(5)));
  await mf.setOptions(options({ ...bindings, BUILD_REVISION: "next" }));
  assert.deepEqual(Buffer.from(await (await api(200, "music/" + item.id, owner)).arrayBuffer()), wav(5));
  await mf.setOptions(options({ ...bindings, BARD_OWNERS: JSON.stringify(owners.slice(1)) }));
  await api(401, "music", owner);
  console.log("Cloud OK: local migration, metadata, idempotence, session across reload, owner rotation");
} finally {
  await local.dispose();
  await mf.dispose();
}

// Freeze the clock only in this Miniflare isolate. No request may supply the server time.
const startTime = Date.now();
const day = 86400;
const clock = days => options(bindings, true, startTime + days * day * 1000);
mf = new Miniflare(clock(0));
try {
  const owner = cookie(await auth(codes[0]));
  const other = cookie(await auth(codes[1]));
  const whole = { "X-Access": "library" };
  const first = digest(wav(1)), second = digest(wav(2)), foreign = digest(wav(3));
  const selected = { "X-Access": "selected", "X-Files": first };
  const grants = async who => (await api(200, "invites", who)).json();
  await upload(owner, 1);
  await upload(other, 3);
  const issued = await api(201, "invites", owner, "POST", { ...whole, "X-Label": "Trusted" });
  const [pending] = await grants(owner);
  const path = "invites/" + pending.id;
  const renew = (who, grant, expected) => api(expected, path + "/extend", who, "POST", { "X-Expires": String(grant.expires) });
  await renew(owner, pending, 404);
  const guest = cookie(await auth((await issued.json()).code), true);
  const [active] = await grants(owner);
  assert.equal(active.scope, "library");
  assert.deepEqual(active.files, []);
  await api(200, "music/" + first, guest, "HEAD");
  await upload(owner, 2);
  await api(206, "music/" + second, guest, "GET", { Range: "bytes=0-1" });
  await api(404, "music/" + foreign, guest);
  await api(403, "music", guest);
  await upload(guest, 9, 403);
  await api(403, "music/" + first, guest, "DELETE");
  await api(403, path, guest, "PATCH", whole);
  await api(403, path, guest, "DELETE");
  await renew(guest, active, 403);
  await renew(other, active, 404);
  await api(404, path, other, "PATCH", whole);
  for (const bad of [{}, { ...whole, "X-Files": first }, { "X-Access": "any" }, { "X-Access": "selected" }])
    await api(400, path, owner, "PATCH", bad);
  await api(404, path, owner, "PATCH", { ...selected, "X-Files": foreign });
  await api(200, path, owner, "PATCH", selected);
  const [limited] = await grants(owner);
  assert.deepEqual(limited.files, [first]);
  assert.equal(limited.scope, "selected");
  assert.equal(limited.expires, active.expires);
  await api(404, "music/" + second, guest, "GET", { Range: "bytes=0-1", ...whole });
  await api(200, "music/" + first, guest, "HEAD");
  await api(200, path, owner, "PATCH", { ...selected, "X-Files": second });
  await api(404, "music/" + first, guest, "HEAD");
  await api(206, "music/" + second, guest, "GET", { Range: "bytes=0-1" });
  await api(200, path, owner, "PATCH", selected);
  await api(200, "music/" + first, owner, "DELETE");
  await upload(owner, 1);
  await api(404, "music/" + first, guest);
  assert.deepEqual((await grants(owner))[0].files, []);
  await api(200, path, owner, "PATCH", whole);
  await api(200, "music/" + first, guest, "HEAD");
  const renewed = await (await renew(owner, active, 200)).json();
  assert.equal(renewed.expires, active.expires + 30 * day);
  await renew(owner, active, 409);
  const unextended = cookie(await auth((await invite(owner, first)).code), true);
  const expired = (await grants(owner)).find(grant => grant.id !== active.id);
  await mf.setOptions(clock(31));
  await api(401, "session", unextended);
  await api(401, "session", owner);
  await api(200, "music/" + second, guest, "HEAD");
  const currentOwner = cookie(await auth(codes[0]));
  await api(404, "invites/" + expired.id + "/extend", currentOwner, "POST", { "X-Expires": String(expired.expires) });
  const ninety = await (await renew(currentOwner, renewed, 200)).json();
  const max = await (await renew(currentOwner, ninety, 200)).json();
  await renew(currentOwner, max, 409);
  await api(200, path, currentOwner, "DELETE");
  await api(401, "music/" + second, guest, "GET", { Range: "bytes=0-1" });
  await renew(currentOwner, max, 404);
  await api(404, path, currentOwner, "PATCH", whole);
  console.log("Cloud OK: library-wide grants, live scope changes, cross-library isolation, renewal, expiration and revocation");
} finally { await mf.dispose(); }
