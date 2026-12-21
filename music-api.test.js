import { describe, expect, it, vi } from "vitest";
import worker from "./worker.mjs";
import { byteRange } from "./music-api.mjs";

function fixture(items = []) {
  const env = {
    OWNER: crypto.randomUUID(), LISTENER: crypto.randomUUID(),
    OWNER_SESSION: crypto.randomUUID(), LISTENER_SESSION: crypto.randomUUID(),
    AUDIO: { list: async () => ({ objects: items }), put: vi.fn(), delete: vi.fn() },
    ASSETS: { fetch: vi.fn() },
  };
  function request(method, body, headers = {}, path = "/api/music") {
    return worker.fetch(new Request("http://localhost" + path, {
      method, body, headers: {
        "X-Bard": "1", "X-Name": "Rain", "X-Format": "wav",
        Cookie: "bard_session=" + env.OWNER_SESSION,
        ...(body && { "Content-Length": String(body.length) }), ...headers,
      },
    }), env);
  }
  return { request, env };
}

const wav = Buffer.from(
  "524946462800000057415645666d74201000000001000100401f0000803e000002001000646174610400000000000000",
  "hex",
);
const stored = size => ({ key: "music/" + crypto.randomUUID(), customMetadata: {}, size });

describe("local music access", () => {
  it("rejects forged roles, missing sessions and cross-site changes without falling back to assets", async () => {
    const { request, env } = fixture();
    expect((await request("GET", null, { Cookie: "", "X-Role": "GM" })).status).toBe(401);
    expect((await request("POST", wav, { Origin: "https://example.org" })).status).toBe(403);
    expect((await request("POST", wav, { "X-Bard": "" })).status).toBe(403);
    expect((await request("DELETE", null, { Cookie: "bard_session=" + env.LISTENER_SESSION }, "/api/music/" + "0".repeat(64))).status).toBe(403);
    expect(env.AUDIO.delete).not.toHaveBeenCalled();
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it("issues an HttpOnly session only for a server-generated access code", async () => {
    const { request, env } = fixture();
    expect((await request("POST", null, {}, "/api/session")).status).toBe(401);
    const response = await request("POST", null, { "X-Code": env.LISTENER }, "/api/session");
    expect(response.headers.get("Set-Cookie")).toContain("HttpOnly");
    expect(await response.json()).toEqual({ owner: false });
  });

  it.each(["mp3","ogg","wav","m4a"])("rejects a fake %s even with a plausible MIME", async format => {
    const { request, env } = fixture();
    const result = await request("POST", Buffer.alloc(128), { "X-Format": format, "Content-Type": "audio/" + format });
    expect(result.status).toBe(415);
    expect(env.AUDIO.put).not.toHaveBeenCalled();
  });

  it("rejects oversized, truncated and mislabelled files", async () => {
    const { request, env } = fixture();
    expect((await request("POST", wav, { "Content-Length": "26214401" })).status).toBe(413);
    expect((await request("POST", wav, { "Content-Length": "8" })).status).toBe(413);
    expect((await request("POST", wav, { "Content-Length": "99" })).status).toBe(400);
    expect((await request("POST", wav, { "X-Format": "mp3" })).status).toBe(415);
    expect(env.AUDIO.put).not.toHaveBeenCalled();
  });

  it("uses the upload timestamp of legacy objects and preserves it on the first rename", async () => {
    const id = "a".repeat(64);
    const old = { ...stored(wav.length), key: "music/" + id, uploaded: new Date(1700000000000),
      customMetadata: { name: "Old", format: "wav", folder: "" }, body: wav };
    const { request, env } = fixture([old]);
    env.AUDIO.get = async () => old;
    const catalog = await (await request("GET")).json();
    expect(catalog.items[0].addedAt).toBe(old.uploaded.getTime());
    expect((await request("PATCH", null, {}, "/api/music/" + id)).status).toBe(200);
    expect(env.AUDIO.put.mock.calls[0][2].customMetadata.addedAt).toBe(String(old.uploaded.getTime()));
  });

  it("checks both file count and byte quota before storing data", async () => {
    for (const items of [[stored(250 * 1024 ** 2)], Array.from({ length: 100 }, () => stored(1024))]) {
      const { request, env } = fixture(items);
      expect((await request("POST", wav)).status).toBe(409);
      expect(env.AUDIO.put).not.toHaveBeenCalled();
    }
  });

  it("prevents two concurrent uploads racing the quota in the local instance", async () => {
    const { request, env } = fixture();
    const responses = await Promise.all([request("POST", wav), request("POST", wav)]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    expect(env.AUDIO.put).toHaveBeenCalledTimes(1);
  });

  it("clamps end and suffix ranges and rejects invalid ranges", () => {
    expect(byteRange("bytes=7-100", 10)).toEqual({ offset: 7, length: 3 });
    expect(byteRange("bytes=-20", 10)).toEqual({ offset: 0, length: 10 });
    for (const invalid of ["bytes=10-", "bytes=-0", "bytes=5-2", "bytes=0-1,4-7", "bytes=-"]) {
      expect(byteRange(invalid, 10)).toBeNull();
    }
  });
});
