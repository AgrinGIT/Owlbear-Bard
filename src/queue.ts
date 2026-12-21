import OBR from "@owlbear-rodeo/sdk";
import {
  EXTENSION_ID, MAX_SYNC_MESSAGE_BYTES, Playlist, Song, syncMessageSize, validPlaylist, validSong,
} from "./model";

export const MUSIC_CHANNEL = EXTENSION_ID + "/music";

export type Command =
  | { type: "START"; list: Playlist }
  | { type: "NEXT" | "PREVIOUS" | "STOP" | "HALT" | "PAUSE" | "RESUME" | "SHUFFLE" | "REPEAT" }
  | { type: "VOLUME" | "SEEK"; value: number }
  | { type: "TRIGGER" | "LEVEL"; song: Song };

export interface NowPlaying {
  song: Song;
  listId: string;
  title: string;
  index: number;
  count: number;
  shuffle: boolean;
  repeat: Playlist["repeat"];
  instance: string;
  paused: boolean;
  offset: number;
  time: number;
  duration: number;
  seekable: boolean;
  failed: boolean;
}

export type Snapshot = { type: "NOW"; revision: number; current: NowPlaying | null };
export type Event = Snapshot | { type: "HIT"; song: Song } | { type: "GAIN"; song: Song } | { type: "SILENCE" };
type Message = Command | Event | { type: "QUERY" };

const nonnegative = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;

function validNow(value: NowPlaying) {
  return !!value && validSong(value.song) && typeof value.instance === "string" && /^[\w-]{1,128}$/.test(value.instance)
    && validPlaylist({ id: value.listId, name: value.title, shuffle: value.shuffle, repeat: value.repeat, tracks: [] })
    && Number.isInteger(value.count) && value.count > 0 && value.count <= 500
    && Number.isInteger(value.index) && value.index >= 0 && value.index < value.count
    && nonnegative(value.time) && nonnegative(value.offset) && nonnegative(value.duration)
    && typeof value.paused === "boolean" && typeof value.seekable === "boolean" && typeof value.failed === "boolean";
}

export function validMessage(data: unknown): data is Message {
  if (!data || typeof data !== "object" || syncMessageSize(data) > MAX_SYNC_MESSAGE_BYTES) return false;
  const m = data as Message;
  switch (m.type) {
    case "START": return validPlaylist(m.list) && m.list.tracks.length > 0;
    case "NOW": return nonnegative(m.revision) && Number.isSafeInteger(m.revision) && (m.current === null || validNow(m.current));
    case "HIT": case "GAIN": case "TRIGGER": case "LEVEL": return validSong(m.song);
    case "VOLUME": return nonnegative(m.value) && m.value <= 100;
    case "SEEK": return nonnegative(m.value);
    case "NEXT": case "PREVIOUS": case "STOP": case "HALT": case "PAUSE": case "RESUME":
    case "SHUFFLE": case "REPEAT": case "QUERY": case "SILENCE": return true;
    default: return false;
  }
}

// A single GM background owns the order. Peers only receive the current track.
export function orderFor(list: Playlist, keepFirst?: number) {
  const order = list.tracks.map((_, i) => i);
  if (list.shuffle) {
    for (let i = order.length - 1; i > 0; --i) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    if (keepFirst !== undefined) order.unshift(...order.splice(order.indexOf(keepFirst), 1));
  }
  return order;
}

export function position(now: NowPlaying) {
  const elapsed = now.paused || now.failed ? 0 : Math.max(0, (Date.now() - now.time) / 1000);
  return Math.min(now.duration || Infinity, now.offset + elapsed);
}

export function sendMusic(message: Message, destination: "ALL" | "LOCAL" = "ALL") {
  if (validMessage(message)) return OBR.broadcast.sendMessage(MUSIC_CHANNEL, message, { destination });
}

export async function listenMusic(self: string, gm: boolean, receive: (event: Event) => void,
  control?: (command: Command | { type: "QUERY" }) => void) {
  const gmIds = (players: { role: string; connectionId: string }[]) =>
    new Set(players.filter(p => p.role === "GM").map(p => p.connectionId));
  let masters = new Set<string>();
  if (!gm) {
    masters = gmIds(await OBR.party.getPlayers());
    OBR.party.onChange(players => {
      const next = gmIds(players);
      const joined = [...next].some(id => !masters.has(id));
      masters = next;
      if (joined && control) void sendMusic({ type: "QUERY" });
    });
  }
  OBR.broadcast.onMessage(MUSIC_CHANNEL, ({ data, connectionId }) => {
    if (!validMessage(data)) return;
    if (data.type === "QUERY") { if (gm) control?.(data); return; }
    if (data.type === "NOW" || data.type === "HIT" || data.type === "GAIN" || data.type === "SILENCE") {
      if (gm ? self === connectionId : masters.has(connectionId)) receive(data);
    } else if (gm && connectionId === self) control?.(data);
  });
  if (!control || !gm) void sendMusic({ type: "QUERY" });
}
