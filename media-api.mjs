// Local-only R2 media API. No public deployment or room authentication is implied.
export const MAX_FILE = 25 * 1024 * 1024;
export const MAX_TOTAL = 100 * 1024 * 1024;
export const MAX_COUNT = 100;
const PREFIX = "media/";
const ID = /^[0-9a-f-]{36}$/;
let mutation = Promise.resolve();
function serial(fn) {
  const next = mutation.then(fn, fn);
  mutation = next.catch(() => {});
  return next;
}
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin" };
function json(value, status = 200) {
  return Response.json(value, { status, headers });
}
function fail(status, message) { throw new HttpError(status, message); }
function matches(secret, value) {
  if (typeof secret !== "string" || secret.length < 24 || secret.length > 256 || value.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i++) diff |= secret.charCodeAt(i) ^ value.charCodeAt(i);
  return diff === 0;
}
function auth(request, env, write) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
  const owner = matches(env.BARD_OWNER_TOKEN, token);
  if (!owner && (write || !matches(env.BARD_LISTENER_TOKEN, token))) fail(401, "Media access token required");
}
async function readLimited(request, max) {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > max)) fail(413, "Request too large");
  if (!request.body) fail(400, "Empty request");
  const reader = request.body.getReader();
  const parts = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) { await reader.cancel(); fail(413, "Request too large"); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return bytes;
}
const ascii = (b, p, n) => String.fromCharCode(...b.subarray(p, p + n));
const u32 = (b, p, le = false) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(p, le);
// Conservative container inspection, not a full codec decoder.
export function detectAudio(b) {
  if (b.length < 16) return null;
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WAVE") {
    const end = u32(b, 4, true) + 8;
    if (end > b.length || end < 12) return null;
    let fmt = false, data = false;
    for (let p = 12; p + 8 <= end;) {
      const size = u32(b, p + 4, true), type = ascii(b, p, 4);
      if (p + 8 + size > end) return null;
      if (type === "fmt " && size >= 16) fmt = true;
      if (type === "data" && size > 0) data = true;
      p += 8 + size + (size % 2);
    }
    return fmt && data ? "audio/wav" : null;
  }
  if (ascii(b, 0, 4) === "OggS" && b[4] === 0 && (b[5] & 2)) {
    const segments = b[26], start = 27 + segments;
    if (start + 8 > b.length) return null;
    return ascii(b, start, 8) === "OpusHead" || (b[start] === 1 && ascii(b, start + 1, 6) === "vorbis") ? "audio/ogg" : null;
  }
  if (ascii(b, 4, 4) === "ftyp") {
    let sound = false, video = false, media = false;
    function boxes(start, end, depth = 0) {
      if (depth > 6) return false;
      let p = start;
      while (p + 8 <= end) {
        let size = u32(b, p), header = 8;
        const type = ascii(b, p + 4, 4);
        if (size === 1) {
          if (p + 16 > end || u32(b, p + 8) !== 0) return false;
          size = u32(b, p + 12); header = 16;
        } else if (size === 0) size = end - p;
        if (size < header || p + size > end) return false;
        if (type === "mdat" && size > header) media = true;
        if (type === "hdlr" && size >= header + 12) {
          const handler = ascii(b, p + header + 8, 4);
          if (handler === "soun") sound = true;
          if (handler === "vide") video = true;
        }
        if (["moov", "trak", "mdia"].includes(type) && !boxes(p + header, p + size, depth + 1)) return false;
        p += size;
      }
      return p === end;
    }
    return boxes(0, b.length) && sound && media && !video ? "audio/mp4" : null;
  }
  let p = 0;
  if (ascii(b, 0, 3) === "ID3") {
    if (b.subarray(6, 10).some(v => v > 127)) return null;
    p = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]) + ((b[5] & 16) ? 10 : 0);
  }
  // MPEG Layer III frame; reject ID3-only files.
  if (p + 4 < b.length && b[p] === 255 && (b[p + 1] & 224) === 224 &&
      (b[p + 1] & 24) !== 8 && (b[p + 1] & 6) === 2 &&
      (b[p + 2] & 240) !== 0 && (b[p + 2] & 240) !== 240 && (b[p + 2] & 12) !== 12) return "audio/mpeg";
  return null;
}
export function parseRange(value, size) {
  if (!value) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!m || (!m[1] && !m[2]) || size <= 0) return false;
  const a = m[1] ? Number(m[1]) : null, b = m[2] ? Number(m[2]) : null;
  if ([a, b].some(n => n !== null && !Number.isSafeInteger(n))) return false;
  const start = a === null ? Math.max(0, size - b) : a;
  const end = a === null || b === null ? size - 1 : Math.min(b, size - 1);
  if (start >= size || end < start) return false;
  return { offset: start, length: end - start + 1 };
}
function label(value, max, empty = false) {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value) || (!empty && !value.trim())) fail(400, "Invalid name or folder");
  return value.trim();
}
function item(object) {
  return { id: object.key.slice(PREFIX.length), name: object.customMetadata?.name || "Audio", folder: object.customMetadata?.folder || "", type: object.httpMetadata?.contentType || "application/octet-stream", size: object.size };
}
async function list(bucket) {
  const result = await bucket.list({ prefix: PREFIX, limit: MAX_COUNT + 1, include: ["customMetadata", "httpMetadata"] });
  if (result.truncated) fail(507, "Local library quota exceeded");
  return result.objects;
}
export async function handleMedia(request, env) {
  const url = new URL(request.url);
  // Dedicated local config; refuse all non-loopback requests even if accidentally deployed.
  if (env.BARD_LOCAL_MEDIA !== "1" || !["localhost", "127.0.0.1"].includes(url.hostname) || !env.MEDIA) return json({ error: "Local media API disabled" }, 404);
  const bucket = env.MEDIA;
  const method = request.method;
  const id = url.pathname.slice("/api/media/".length);
  const collection = url.pathname === "/api/media";
  try {
    if (!collection && (!url.pathname.startsWith("/api/media/") || !ID.test(id))) fail(404, "Not found");
    // Only the same-origin extension may issue API requests; no CORS grants.
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) fail(403, "Origin rejected");
    auth(request, env, collection || !["GET", "HEAD"].includes(method));
    if (collection && method === "GET") return json((await list(bucket)).map(item));
    if (collection && method === "POST") return await serial(async () => {
      const name = label(url.searchParams.get("name"), 80);
      const folder = label(url.searchParams.get("folder") || "", 80, true);
      const objects = await list(bucket);
      const used = objects.reduce((sum, o) => sum + o.size, 0);
      if (objects.length >= MAX_COUNT || used >= MAX_TOTAL) fail(507, "Library quota exceeded");
      const bytes = await readLimited(request, Math.min(MAX_FILE, MAX_TOTAL - used));
      const type = detectAudio(bytes);
      if (!type) fail(415, "Unsupported or invalid audio container");
      const object = await bucket.put(PREFIX + crypto.randomUUID(), bytes, { httpMetadata: { contentType: type }, customMetadata: { name, folder } });
      return json(item(object), 201);
    });
    if (!collection && ["GET", "HEAD"].includes(method)) {
      const key = PREFIX + id, object = await bucket.head(key);
      if (!object) fail(404, "Audio not found");
      const range = parseRange(request.headers.get("Range"), object.size);
      const h = new Headers({ ...headers, "Content-Type": object.httpMetadata?.contentType || "application/octet-stream", "Accept-Ranges": "bytes" });
      if (range === false) { h.set("Content-Range", "bytes */" + object.size); return new Response(null, { status: 416, headers: h }); }
      h.set("Content-Length", String(range?.length ?? object.size));
      if (range) h.set("Content-Range", "bytes " + range.offset + "-" + (range.offset + range.length - 1) + "/" + object.size);
      if (method === "HEAD") return new Response(null, { status: range ? 206 : 200, headers: h });
      const body = await bucket.get(key, range ? { range } : {});
      if (!body) fail(404, "Audio not found");
      return new Response(body.body, { status: range ? 206 : 200, headers: h });
    }
    if (!collection && method === "PATCH") return await serial(async () => {
      let fields;
      try { fields = JSON.parse(new TextDecoder().decode(await readLimited(request, 2048))); }
      catch (error) { if (error instanceof HttpError) throw error; fail(400, "Invalid metadata"); }
      const name = label(fields?.name, 80), folder = label(fields?.folder, 80, true);
      const old = await bucket.get(PREFIX + id);
      if (!old) fail(404, "Audio not found");
      const object = await bucket.put(old.key, old.body, { httpMetadata: old.httpMetadata, customMetadata: { name, folder } });
      return json(item(object));
    });
    if (!collection && method === "DELETE") return await serial(async () => {
      await bucket.delete(PREFIX + id);
      return new Response(null, { status: 204, headers });
    });
    return json({ error: "Method not allowed" }, 405);
  } catch (error) {
    return json({ error: error instanceof HttpError ? error.message : "Media storage failed" }, error instanceof HttpError ? error.status : 500);
  }
}
