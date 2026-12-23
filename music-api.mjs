import { audioType } from "./audio-format.mjs";

const limits = { file: 25 * 1024 ** 2, total: 250 * 1024 ** 2, count: 100 };
const headers = {
  "Cache-Control": "private, no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};
const json = (data, status = 200) => Response.json(data, { status, headers });
const error = (status, message) => json({ error: message }, status);

const addedAt = object => Number(object.customMetadata.addedAt) || object.uploaded?.getTime() || 0;

async function catalog(bucket) {
  const items = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: "music/", include: ["customMetadata"], cursor });
    for (const object of page.objects) {
      const { name, folder, format } = object.customMetadata;
      items.push({ id: object.key.slice(6), size: object.size, addedAt: addedAt(object), name, folder, format });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { items, used: items.reduce((n, item) => n + item.size, 0), limits };
}

function metadata(request) {
  try {
    const read = key => decodeURIComponent(request.headers.get(key) || "").trim();
    const name = read("X-Name"), folder = read("X-Folder");
    if (!name || name.length > 80 || folder.length > 40 || /[\x00-\x1f\x7f]/.test(name + folder)) return null;
    return { name, folder };
  } catch { return null; }
}

export async function readAudio(request) {
  const length = Number(request.headers.get("Content-Length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > limits.file) return error(413, "Choose a non-empty file up to 25 MiB.");
  const format = request.headers.get("X-Format");
  if (!["wav", "ogg", "mp3", "m4a"].includes(format)) return error(415, "Choose MP3, WAV, OGG or M4A.");
  const data = new Uint8Array(length);
  let offset = 0;
  if (!request.body) return error(400, "Missing audio.");
  for await (const chunk of request.body) {
    if (offset + chunk.length > length) return error(413, "File exceeds declared size.");
    data.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== length) return error(400, "Incomplete upload.");
  const contentType = audioType(data, format);
  if (!contentType) return error(415, "Invalid or unsupported audio for this file extension.");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const id = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  return { data, format, contentType, id };
}

export { limits, json, error, metadata, stream };

async function upload(request, bucket, fields) {
  const audio = await readAudio(request);
  if (audio instanceof Response) return audio;
  const { data, format, contentType, id } = audio;
  const { items, used } = await catalog(bucket);
  if (items.some(item => item.id === id)) return json({ id, duplicate: true });
  if (items.length >= limits.count || used + data.length > limits.total) return error(409, "Music library quota reached.");
  await bucket.put("music/" + id, data, { httpMetadata: { contentType }, customMetadata: { ...fields, format, addedAt: String(Date.now()) } });
  return json({ id }, 201);
}

async function mutate(request, bucket, key) {
  const fields = metadata(request);
  if (request.method === "DELETE" && key) {
    if (!await bucket.head(key)) return error(404, "Track not found.");
    await bucket.delete(key);
    return json({ deleted: true });
  }
  if (!fields) return error(400, "Check the name and folder.");
  if (!key && request.method === "POST") return upload(request, bucket, fields);
  if (key && request.method === "PATCH") {
    const object = await bucket.get(key);
    if (!object) return error(404, "Track not found.");
    await bucket.put(key, object.body, {
      httpMetadata: object.httpMetadata, customMetadata: { ...object.customMetadata, ...fields, addedAt: String(addedAt(object)) },
    });
    return json({ updated: true });
  }
  return error(405, "Unsupported method.");
}

export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { offset: start, length: end - start + 1 } : null;
}

async function stream(request, bucket, key) {
  const object = await bucket.head(key);
  if (!object) return error(404, "Track not found.");
  const response = new Headers(headers);
  response.set("Content-Type", object.httpMetadata.contentType);
  response.set("Accept-Ranges", "bytes");
  response.set("ETag", object.httpEtag);
  const raw = request.headers.get("Range");
  const validator = request.headers.get("If-Range");
  let range;
  if (request.method === "GET" && raw && (!validator || validator === object.httpEtag)) {
    range = byteRange(raw, object.size);
    if (!range) {
      response.set("Content-Range", "bytes */" + object.size);
      return new Response(null, { status: 416, headers: response });
    }
    response.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  }
  response.set("Content-Length", String(range?.length ?? object.size));
  if (request.method === "HEAD") return new Response(null, { headers: response });
  const result = await bucket.get(key, range ? { range } : {});
  if (!result) return error(404, "Track not found.");
  return new Response(result.body, { status: range ? 206 : 200, headers: response });
}

// A single local Miniflare instance owns this bucket. Prevent overlapping quota checks.
let writing = false;
export async function musicApi(request, env) {
  const url = new URL(request.url);
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || !env.AUDIO ||
      !env.OWNER || !env.LISTENER || !env.OWNER_SESSION || !env.LISTENER_SESSION) return error(503, "Start npm run dev:r2.");
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") return error(403, "Invalid origin.");
  const read = ["GET", "HEAD"].includes(request.method);
  if (!read && request.headers.get("X-Bard") !== "1") return error(403, "Invalid request.");
  const session = /(?:^|; *)bard_session=([^;]+)/.exec(request.headers.get("Cookie") || "")?.[1];
  const owner = session === env.OWNER_SESSION;
  if (url.pathname === "/api/session" && request.method === "POST") {
    const code = request.headers.get("X-Code");
    const token = code === env.OWNER ? env.OWNER_SESSION : code === env.LISTENER ? env.LISTENER_SESSION : null;
    if (!token) return error(401, "Invalid access code.");
    const result = json({ owner: code === env.OWNER });
    result.headers.set("Set-Cookie", "bard_session=" + token + "; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/; Max-Age=43200");
    return result;
  }
  if (!owner && session !== env.LISTENER_SESSION) return error(401, "Access code required.");
  if (url.pathname === "/api/session" && read) return json({ owner });
  const route = /^\/api\/music(?:\/([a-f0-9]{64}))?$/.exec(url.pathname);
  if (!route) return error(404, "Unknown endpoint.");
  const key = route[1] && "music/" + route[1];
  if (!owner && (!key || !read)) return error(403, "Owner access required.");
  try {
    if (read && key) return await stream(request, env.AUDIO, key);
    if (read) return json(await catalog(env.AUDIO));
    if (writing) return error(409, "Library busy. Try again.");
    writing = true;
    try { return await mutate(request, env.AUDIO, key); }
    finally { writing = false; }
  } catch {
    return error(500, "Local storage operation failed.");
  }
}
