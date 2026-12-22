import { broadcast, Room } from "./room";
import OBR from "@owlbear-rodeo/sdk";
import {
  EXTENSION_ID, MAX_SYNC_MESSAGE_BYTES, Playlist, publicSong, Song, shareable, syncMessageSize, validPlaylist, validSong,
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
  seekId?: number;
}

// Rebuild from the wire schema before relaying a track after a change of GM.
export function publicNow(now: NowPlaying): NowPlaying {
  const { song, listId, title, index, count, shuffle, repeat, instance, paused, offset, time,
    duration, seekable, failed, seekId } = now;
  return { song: publicSong(song), listId, title, index, count, shuffle, repeat, instance, paused,
    offset, time, duration, seekable, failed, seekId };
}

export type Snapshot = { type: "NOW"; revision: number; current: NowPlaying | null };
export type Event = Snapshot | { type: "HIT"; song: Song } | { type: "GAIN"; song: Song } | { type: "SILENCE" };
type Message = Command | Event | { type: "QUERY" };

const nonnegative = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;

function validNow(value: NowPlaying) {
  return !!value && (value.seekId === undefined || (nonnegative(value.seekId) && Number.isSafeInteger(value.seekId)))
    && validSong(value.song) && shareable(value.song.url) && typeof value.instance === "string" && /^[\w-]{1,128}$/.test(value.instance)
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
    case "START": return validPlaylist(m.list) && m.list.tracks.length > 0 && m.list.tracks.every(song => shareable(song.url))
      && syncMessageSize({ ...m, serial: Number.MAX_SAFE_INTEGER }) <= MAX_SYNC_MESSAGE_BYTES;
    case "NOW": return nonnegative(m.revision) && Number.isSafeInteger(m.revision) && (m.current === null || validNow(m.current));
    case "HIT": case "GAIN": case "TRIGGER": case "LEVEL": return validSong(m.song) && shareable(m.song.url);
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

export function position(now: NowPlaying, at = Date.now()) {
  const elapsed = now.paused || now.failed ? 0 : Math.max(0, (at - now.time) / 1000);
  return Math.min(now.duration || Infinity, now.offset + elapsed);
}

let serial = 0;
export function sendMusic(message: Message, destination: "ALL" | "LOCAL" = "ALL") {
  const packet = message.type === "NOW" || message.type === "QUERY" ? message
    : { ...message, serial: serial = Math.max(serial + 1, Date.now() * 1000) };
  if (validMessage(packet)) return broadcast(MUSIC_CHANNEL, packet, { destination });
}

export function listenMusic(room: Room, receive: (event: Event) => void,
  control?: (command: Command | { type: "QUERY" }) => void) {
  let leader = room.leader;
  let lastCommand = 0, lastEffect = 0;
  OBR.broadcast.onMessage(MUSIC_CHANNEL, ({ data, connectionId }) => {
    if (!validMessage(data) || !room.known(connectionId)) return;
    if (leader !== room.leader) {
      leader = room.leader;
      lastCommand = lastEffect = 0;
    }
    if (data.type === "QUERY") { if (room.controls) control?.(data); return; }
    if (data.type === "NOW") {
      if (room.fromLeader(connectionId) || (!control && connectionId === room.self && room.leader)) receive(data);
      return;
    }
    if (!("serial" in data) || !nonnegative(data.serial) || !Number.isSafeInteger(data.serial)) return;
    if (data.type === "HIT" || data.type === "GAIN" || data.type === "SILENCE") {
      if (!room.fromLeader(connectionId) || data.serial <= lastEffect) return;
      lastEffect = data.serial;
      if (data.type === "HIT" && Math.abs(room.now() - data.serial / 1000) > 8000) return;
      receive(data);
    } else if (room.controls && connectionId === room.self && data.serial > lastCommand) {
      lastCommand = data.serial;
      control?.(data);
    }
  });
}
