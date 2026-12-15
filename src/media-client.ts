import { EXTENSION_ID } from "./model";

export const MEDIA_TOKEN_KEY = EXTENSION_ID + "/media-access";
export const MEDIA_FILE_LIMIT = 25 * 1024 * 1024;
export interface MediaItem {
  id: string;
  name: string;
  folder: string;
  type: string;
  size: number;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = new Set(["audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4"]);

export function localMediaEnabled(hostname = location.hostname): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

export function mediaId(value: string, origin = location.origin): string | null {
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.username || url.password || url.search || url.hash) return null;
    const id = url.pathname.slice("/api/media/".length);
    return url.pathname.startsWith("/api/media/") && UUID.test(id) ? id : null;
  } catch { return null; }
}

export function mediaUrl(id: string): string {
  if (!UUID.test(id)) throw new Error("Invalid audio identifier");
  return new URL("/api/media/" + id, location.origin).href;
}

export function getMediaToken(): string {
  try { return sessionStorage.getItem(MEDIA_TOKEN_KEY) || ""; }
  catch { return ""; }
}

export function setMediaToken(value: string): void {
  if (value && (!/^[!-~]{24,256}$/.test(value))) throw new Error("Enter an access token of 24–256 printable characters.");
  if (value) sessionStorage.setItem(MEDIA_TOKEN_KEY, value);
  else sessionStorage.removeItem(MEDIA_TOKEN_KEY);
}

function authorization(): string {
  if (!localMediaEnabled()) throw new Error("Local media API is disabled.");
  const token = getMediaToken();
  if (!token) throw new Error("Set your local media access token first.");
  return "Bearer " + token;
}

async function responseError(response: Response): Promise<Error> {
  try {
    const body = await response.json() as { error?: unknown };
    if (typeof body.error === "string") return new Error(body.error);
  } catch { /* Vite's HTML fallback is not a media API. */ }
  return new Error("Media API returned " + response.status + ". Start the local R2 Worker.");
}

async function api(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set("Authorization", authorization());
  const response = await fetch(path, { ...options, headers, cache: "no-store", credentials: "omit", redirect: "error" });
  if (!response.ok) throw await responseError(response);
  return response;
}

function checkedItem(value: unknown): MediaItem {
  const v = value as Partial<MediaItem> | null;
  if (!v || typeof v.id !== "string" || !UUID.test(v.id) ||
      typeof v.name !== "string" || !v.name.trim() || v.name.length > 80 ||
      typeof v.folder !== "string" || v.folder.length > 80 ||
      typeof v.type !== "string" || !TYPES.has(v.type) ||
      typeof v.size !== "number" || !Number.isSafeInteger(v.size) || v.size <= 0 || v.size > MEDIA_FILE_LIMIT) {
    throw new Error("Invalid response from local media API.");
  }
  return v as MediaItem;
}

export async function listMedia(): Promise<MediaItem[]> {
  const response = await api("/api/media");
  const data: unknown = await response.json();
  if (!Array.isArray(data) || data.length > 100) throw new Error("Invalid media library response.");
  return data.map(checkedItem);
}

export async function editMedia(id: string, name: string, folder: string): Promise<MediaItem> {
  const response = await api(mediaUrl(id), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, folder }) });
  return checkedItem(await response.json());
}

export async function deleteMedia(id: string): Promise<void> {
  await api(mediaUrl(id), { method: "DELETE" });
}

// The background frame obtains bytes with its own token. A blob URL stays in
// that frame; it never appears in scene metadata or a room message.
export async function loadMediaBlob(id: string): Promise<string> {
  const response = await api(mediaUrl(id));
  const type = response.headers.get("Content-Type") || "";
  if (!TYPES.has(type)) throw new Error("Invalid audio response.");
  const length = Number(response.headers.get("Content-Length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > MEDIA_FILE_LIMIT) throw new Error("Invalid audio size.");
  const blob = await response.blob();
  if (blob.size !== length) throw new Error("Incomplete audio response.");
  return URL.createObjectURL(blob);
}

export function uploadMedia(file: File, folder: string, progress: (percent: number) => void, signal: AbortSignal): Promise<MediaItem> {
  if (!/\.(mp3|wav|ogg|m4a)$/i.test(file.name)) return Promise.reject(new Error("Choose MP3, WAV, OGG or M4A."));
  if (!file.size || file.size > MEDIA_FILE_LIMIT) return Promise.reject(new Error("Audio files must be between 1 byte and 25 MiB."));
  const name = file.name.replace(/\.[^.]+$/, "").trim().slice(0, 80) || "Audio";
  const params = new URLSearchParams({ name, folder: folder.trim().slice(0, 80) });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    if (signal.aborted) { reject(new Error("Upload cancelled.")); return; }
    xhr.open("POST", "/api/media?" + params.toString());
    xhr.setRequestHeader("Authorization", authorization());
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.timeout = 120000;
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) progress(Math.round(event.loaded * 100 / event.total));
    };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status !== 201) throw new Error(typeof data?.error === "string" ? data.error : "Upload failed.");
        resolve(checkedItem(data));
      } catch (error) { reject(error); }
    };
    xhr.onerror = () => reject(new Error("Cannot reach local R2 Worker."));
    xhr.ontimeout = () => reject(new Error("Upload timed out."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(file);
  });
}
