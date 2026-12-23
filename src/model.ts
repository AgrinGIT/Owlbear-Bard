export const EXTENSION_ID = "io.github.agringit.owlbear-bard";
export const LIBRARY_KEY = `${EXTENSION_ID}/library`;
export const MASTER_KEY = `${EXTENSION_ID}/master`;
export const CHANNEL = `${EXTENSION_ID}/sync`;
export const LOCAL_CHANNEL = `${EXTENSION_ID}/local`;
export const MAX_SYNC_MESSAGE_BYTES = 15 * 1024;

export const LIBRARY_LIMITS = {
  folders: 200,
  scenes: 500,
  tracksPerScene: 50,
  totalTracks: 2000,
  activeScenes: 50,
  nameLength: 80,
  iconLength: 32,
  idLength: 128,
  urlLength: 2048,
} as const;

export type OutputScope = "GLOBAL" | "LOCAL";
export type SourceKind = "auto" | "audio" | "youtube";

export interface Track {
  id: string;
  name: string;
  url: string;
  kind: SourceKind;
  volume: number;
  muted: boolean;
  loop: boolean;
  delayMin: number;
  delayMax: number;
  // Playback-only times in milliseconds, relative to the scene clock.
  heldAt?: number;
  skipped?: number;
}

export interface Scene {
  id: string;
  folderId: string;
  name: string;
  icon: string;
  color: string;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  tracks: Track[];
}

export interface Folder {
  id: string;
  name: string;
  color: string;
  icon?: string;
}

export interface Song {
  id: string;
  name: string;
  url: string;
  volume: number;
}

export interface Playlist {
  id: string;
  name: string;
  tracks: Song[];
  shuffle: boolean;
  repeat: "off" | "one" | "all";
}

export interface SavedLink {
  id: string;
  name: string;
  folder: string;
  url: string;
  addedAt: number;
}

export type Collection = Required<Library>;

export function migrateLibrary(library: Library): Collection {
  return { ...library, links: library.links ?? [], playlists: library.playlists ?? [], effects: library.effects ?? [] };
}

export interface Library {
  links?: SavedLink[];
  playlists?: Playlist[];
  effects?: Song[];
  version: 1;
  folders: Folder[];
  scenes: Scene[];
}

// Build the v1 backup explicitly. Legacy objects may have additional private fields.
export function libraryBackup(library: Collection): string | null {
  function safe(url: string) {
    if (shareable(url)) return true;
    if (!validSourceUrl(url)) return false;
    const value = new URL(url);
    return (!value.search && !value.hash) || savedUrl(url) === url;
  }
  const tracks = [...library.scenes, ...library.playlists].flatMap(list => list.tracks);
  if (![...tracks, ...library.effects, ...library.links].every(item => safe(item.url))) return null;
  const song = ({ id, name, url, volume }: Song) => ({ id, name, url, volume });
  const backup: Collection = {
    version: 1,
    folders: library.folders.map(({ id, name, color, icon }) => ({ id, name, color, icon })),
    scenes: library.scenes.map(({ id, folderId, name, icon, color, volume, fadeIn, fadeOut, tracks }) => ({
      id, folderId, name, icon, color, volume, fadeIn, fadeOut,
      tracks: tracks.map(track => ({
        ...song(track), kind: track.kind, muted: track.muted, loop: track.loop,
        delayMin: track.delayMin, delayMax: track.delayMax,
      })),
    })),
    playlists: library.playlists.map(({ id, name, shuffle, repeat, tracks }) =>
      ({ id, name, shuffle, repeat, tracks: tracks.map(song) })),
    effects: library.effects.map(song),
    links: library.links.map(({ id, name, url, folder, addedAt }) => ({ id, name, url, folder, addedAt })),
  };
  return JSON.stringify(backup, null, 2);
}

export interface ActiveScene {
  scene: Scene;
  startedAt: number;
  pausedAt?: number;
}

export interface PlaybackState {
  version: 1;
  revision: number;
  status: "playing" | "paused";
  scope: OutputScope;
  updatedAt: number;
  pausedAt?: number;
  active: ActiveScene[];
}

export interface MasterSettings {
  volume: number;
  muted: boolean;
}

export type SyncMessage = { type: "STATE" | "MIX"; state: PlaybackState } | { type: "REQUEST_STATE" };
export type LocalMessage =
  | { type: "UNLOCK" }
  | { type: "PREVIEW"; scene: Scene }
  | { type: "STOP_PREVIEW" }
  | { type: "QUEUE_FILES"; urls: string[] }
  | { type: "PREVIEW_DONE"; id: string; failed: boolean }
  | { type: "MASTER"; volume: number; muted: boolean; revision?: number };

export const emptyState = (): PlaybackState => ({
  version: 1,
  revision: 0,
  status: "playing",
  scope: "GLOBAL",
  updatedAt: Date.now(),
  active: [],
});

export const starterLibrary = (name = "My scenes"): Library => {
  const folderId = crypto.randomUUID();
  return {
    version: 1,
    folders: [{ id: folderId, name, color: "#8b6ff7" }],
    scenes: [],
  };
};

export const uploadedSource = (url: string) => /^\/api\/music\/[a-f0-9]{64}$/.test(url);

export function detectSource(value: string) {
  if (uploadedSource(value)) return "Uploaded audio";
  if (!validSourceUrl(value)) return "Invalid URL";
  try {
    const hostname = new URL(value).hostname.toLowerCase().replace(/\.$/, "");
    if (/(^|\.)suno\.(com|ai)$/.test(hostname)) return "Suno";
    if (/(^|\.)(youtu\.be|youtube\.com|youtube-nocookie\.com)$/.test(hostname)) return "YouTube";
    if (hostname === "dropbox.com" || hostname === "www.dropbox.com") return "Dropbox";
    return "Direct audio";
  } catch { return "Invalid URL"; }
}

// Old libraries may contain URLs that are safe to retain but not to broadcast.
export function shareable(value: string) {
  if (uploadedSource(value)) return true;
  if (!playableAudio(value) || value !== value.trim()) return false;
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.hash || !host.includes(".") || host.endsWith(".local")
    || host.endsWith(".localhost") || host.endsWith(".internal") || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  // Keep only public Dropbox download switches. Arbitrary queries and fragments
  // may contain capabilities even if the parameter names look innocuous.
  return !url.search || (detectSource(value) === "Dropbox" && /^\?(raw|dl)=[01]$/.test(url.search));
}

// Store only the public document URL. Never resolve short links or import access parameters.
export function savedUrl(input: string): string | null {
  if (!validSourceUrl(input) || uploadedSource(input) || /[\x00-\x20\\]/.test(input)) return null;
  const url = new URL(input);
  if (url.protocol !== "https:" || url.port || url.hash || url.href.length > LIBRARY_LIMITS.urlLength) return null;
  const source = detectSource(input);
  if (source === "YouTube") {
    const host = url.hostname;
    if (!/^(?:(?:www\.|m\.|music\.)?youtube\.com|(?:www\.)?youtu\.be|(?:www\.)?youtube-nocookie\.com)$/.test(host)) return null;
    const path = url.pathname;
    const id = host.endsWith("youtu.be") ? /^\/([\w-]+)\/?$/.exec(path)?.[1]
      : path === "/watch" ? url.searchParams.get("v") : /^\/(?:shorts|embed|live)\/([\w-]+)\/?$/.exec(path)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? "https://www.youtube.com/watch?v=" + id : null;
  }
  if (source === "Suno") {
    if (!/^(www\.)?suno\.(com|ai)$/.test(url.hostname) || !/^\/(?:song|s)\/[\w-]+\/?$/.test(url.pathname)) return null;
    return url.origin + url.pathname.replace(/\/$/, "");
  }
  if (!shareable(input)) return null;
  const result = normalizeAudioUrl(url.href);
  return result.length <= LIBRARY_LIMITS.urlLength && shareable(result) ? result : null;
}

function validLink(value: unknown): value is SavedLink {
  const link = record(value);
  return !!link && validId(link.id) && validName(link.name)
    && typeof link.folder === "string" && link.folder.length <= LIBRARY_LIMITS.nameLength
    && typeof link.url === "string" && savedUrl(link.url) === link.url
    && Number.isSafeInteger(link.addedAt) && (link.addedAt as number) >= 0
    && Object.keys(link).every(key => ["id", "name", "folder", "url", "addedAt"].includes(key));
}

export function publicSong({ id, name, url, volume }: Song): Song {
  return { id, name, url, volume };
}

export function publicMix(state: PlaybackState): PlaybackState {
  const { revision, updatedAt } = state;
  if (state.scope === "LOCAL") return { ...emptyState(), revision, updatedAt, scope: "LOCAL" };
  const active: ActiveScene[] = [];
  for (const { scene, startedAt, pausedAt } of state.active) {
    const tracks = scene.tracks.filter(track => sourceKind(track) === "audio" && shareable(track.url))
      .map(track => ({
        ...publicSong(track), kind: "audio" as const, muted: track.muted, loop: track.loop,
        delayMin: track.delayMin, delayMax: track.delayMax, heldAt: track.heldAt, skipped: track.skipped,
      }));
    if (!tracks.length) continue;
    const { id, name, volume, fadeIn, fadeOut } = scene;
    active.push({ startedAt, pausedAt, scene: { id, name, volume, fadeIn, fadeOut,
      folderId: "room", color: "#8b6ff7", icon: "", tracks } });
  }
  return { version: 1, revision, updatedAt, scope: "GLOBAL", status: state.status, pausedAt: state.pausedAt, active };
}

export function adjustTrack(state: PlaybackState, sceneId: string, trackId: string,
  change: "pause" | "stop" | number, time = Date.now()): PlaybackState {
  const active = state.active.flatMap(item => {
    if (item.scene.id !== sceneId) return [item];
    const at = item.pausedAt ?? (state.status === "paused" ? state.pausedAt ?? state.updatedAt : time);
    const elapsed = Math.max(0, at - item.startedAt);
    const tracks = item.scene.tracks.flatMap((track): Track[] => {
      if (track.id !== trackId) return [track];
      if (change === "stop") return [];
      if (typeof change === "number") return [{ ...track, volume: change, muted: false }];
      if (track.heldAt === undefined) return [{ ...track, heldAt: elapsed }];
      return [{ ...track, heldAt: undefined, skipped: (track.skipped ?? 0) + Math.max(0, elapsed - track.heldAt) }];
    });
    return tracks.length ? [{ ...item, scene: { ...item.scene, tracks } }] : [];
  });
  return { ...state, active };
}

export function sourceKind(track: Track): "audio" | "youtube" {
  if (track.kind !== "auto") return track.kind;
  return detectSource(track.url) === "YouTube" ? "youtube" : "audio";
}

export function normalizeAudioUrl(value: string): string {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    const hostname = url.hostname.toLowerCase();
    if (hostname === "dropbox.com" || hostname === "www.dropbox.com") {
      url.searchParams.delete("dl");
      url.searchParams.set("raw", "1");
      return url.toString();
    }
  } catch {
    // Validation reports malformed URLs; normalization stays lossless.
  }
  return trimmed;
}

export function masterShouldMute(master: MasterSettings, level: number): boolean {
  return (master.muted || master.volume === 0) && level <= 0.001;
}

export function validSourceUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > LIBRARY_LIMITS.urlLength) return false;
  if (uploadedSource(value)) return true;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:")
      && !!url.hostname
      && !url.username
      && !url.password;
  } catch { return false; }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function validId(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= LIBRARY_LIMITS.idLength
    && /^[a-z0-9._:-]+$/i.test(value);
}

function validName(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= LIBRARY_LIMITS.nameLength;
}

function validIcon(value: unknown): value is string {
  return typeof value === "string" && value.length <= LIBRARY_LIMITS.iconLength;
}

function validColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

function numberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function validTrack(value: unknown): value is Track {
  const track = record(value);
  return !!track
    && validId(track.id)
    && validName(track.name)
    && validSourceUrl(track.url)
    && (track.kind === "auto" || track.kind === "audio" || track.kind === "youtube")
    && numberInRange(track.volume, 0, 100)
    && typeof track.muted === "boolean"
    && typeof track.loop === "boolean"
    && numberInRange(track.delayMin, 0, 3600)
    && numberInRange(track.delayMax, 0, 3600)
    && (track.heldAt === undefined || numberInRange(track.heldAt, 0, Number.MAX_SAFE_INTEGER))
    && (track.skipped === undefined || numberInRange(track.skipped, 0, Number.MAX_SAFE_INTEGER));
}

export function validScene(value: unknown): value is Scene {
  const scene = record(value);
  if (!scene
    || !validId(scene.id)
    || !validId(scene.folderId)
    || !validName(scene.name)
    || !validIcon(scene.icon)
    || !validColor(scene.color)
    || !numberInRange(scene.volume, 0, 100)
    || !numberInRange(scene.fadeIn, 0, 30)
    || !numberInRange(scene.fadeOut, 0, 30)
    || !Array.isArray(scene.tracks)
    || scene.tracks.length < 1
    || scene.tracks.length > LIBRARY_LIMITS.tracksPerScene
    || !scene.tracks.every(validTrack)) return false;
  return new Set(scene.tracks.map(track => track.id)).size === scene.tracks.length;
}

export function validSong(value: unknown): value is Song {
  const song = record(value);
  return !!song && validId(song.id) && validName(song.name) && numberInRange(song.volume, 0, 100)
    && typeof song.url === "string" && playableAudio(song.url);
}

export function playableAudio(value: string) {
  if (uploadedSource(value)) return true;
  if (!["Direct audio", "Dropbox"].includes(detectSource(value))) return false;
  const url = new URL(value);
  for (const key of url.searchParams.keys()) {
    if (/^(?:x-amz-.+|x-goog-.+|sig|signature|token|access_token|key-pair-id)$/i.test(key)) return false;
  }
  return true;
}

function uniqueItems<T extends { id: string }>(value: unknown, valid: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.length <= 500 && value.every(valid)
    && new Set(value.map(item => item.id)).size === value.length;
}

export function validPlaylist(value: unknown): value is Playlist {
  const list = record(value);
  return !!list && validId(list.id) && validName(list.name) && typeof list.shuffle === "boolean"
    && (list.repeat === "off" || list.repeat === "one" || list.repeat === "all")
    && uniqueItems(list.tracks, validSong);
}

export function validLibrary(value: unknown): value is Library {
  const data = record(value);
  if (!data
    || data.version !== 1
    || (data.links !== undefined && (!uniqueItems(data.links, validLink)
      || new Set(data.links.map(link => link.url)).size !== data.links.length))
    || (data.effects !== undefined && !uniqueItems(data.effects, validSong))
    || (data.playlists !== undefined && (!uniqueItems(data.playlists, validPlaylist)
      || data.playlists.reduce((sum, list) => sum + list.tracks.length, 0) > LIBRARY_LIMITS.totalTracks))
    || !Array.isArray(data.folders)
    || !Array.isArray(data.scenes)
    || data.folders.length < 1
    || data.folders.length > LIBRARY_LIMITS.folders
    || data.scenes.length > LIBRARY_LIMITS.scenes) return false;

  const foldersValid = data.folders.every(value => {
    const folder = record(value);
    return !!folder
      && validId(folder.id)
      && validName(folder.name)
      && validColor(folder.color)
      && (folder.icon === undefined || validIcon(folder.icon));
  });
  if (!foldersValid) return false;

  const folderIds = new Set(data.folders.map(folder => folder.id));
  if (folderIds.size !== data.folders.length) return false;
  if (!data.scenes.every(scene => validScene(scene) && folderIds.has(scene.folderId))) return false;
  if (new Set(data.scenes.map(scene => scene.id)).size !== data.scenes.length) return false;
  return data.scenes.reduce((total, scene) => total + scene.tracks.length, 0) <= LIBRARY_LIMITS.totalTracks;
}

export function validPlaybackState(value: unknown): value is PlaybackState {
  const state = record(value);
  if (!state
    || state.version !== 1
    || !Number.isSafeInteger(state.revision)
    || (state.revision as number) < 0
    || (state.status !== "playing" && state.status !== "paused")
    || (state.scope !== "GLOBAL" && state.scope !== "LOCAL")
    || !numberInRange(state.updatedAt, 0, Number.MAX_SAFE_INTEGER)
    || (state.pausedAt !== undefined && !numberInRange(state.pausedAt, 0, Number.MAX_SAFE_INTEGER))
    || !Array.isArray(state.active)
    || state.active.length > LIBRARY_LIMITS.activeScenes) return false;

  const activeValid = state.active.every(value => {
    const active = record(value);
    return !!active
      && validScene(active.scene)
      && numberInRange(active.startedAt, 0, Number.MAX_SAFE_INTEGER)
      && (active.pausedAt === undefined || numberInRange(active.pausedAt, 0, Number.MAX_SAFE_INTEGER));
  });
  return activeValid
    && new Set(state.active.map(active => active.scene.id)).size === state.active.length
    && state.active.reduce((total, active) => total + active.scene.tracks.length, 0) <= LIBRARY_LIMITS.totalTracks;
}

export function syncMessageSize(value: unknown): number {
  try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; }
  catch { return Number.POSITIVE_INFINITY; }
}

export function validSyncMessage(value: unknown): value is SyncMessage {
  const message = record(value);
  return !!message
    && syncMessageSize(value) <= MAX_SYNC_MESSAGE_BYTES
    && (message.type === "REQUEST_STATE" || ((message.type === "STATE" || message.type === "MIX") && validPlaybackState(message.state)));
}

export function validLocalMessage(value: unknown): value is LocalMessage {
  const message = record(value);
  if (!message || typeof message.type !== "string" || syncMessageSize(value) > MAX_SYNC_MESSAGE_BYTES) return false;
  if (message.type === "UNLOCK" || message.type === "STOP_PREVIEW") return true;
  if (message.type === "QUEUE_FILES") return Array.isArray(message.urls) && message.urls.every(url => typeof url === "string" && uploadedSource(url));
  if (message.type === "PREVIEW_DONE") return validId(message.id) && typeof message.failed === "boolean";
  if (message.type === "PREVIEW") return validScene(message.scene);
  return message.type === "MASTER"
    && numberInRange(message.volume, 0, 100)
    && typeof message.muted === "boolean"
    && (message.revision === undefined
      || (Number.isSafeInteger(message.revision) && (message.revision as number) >= 0));
}
