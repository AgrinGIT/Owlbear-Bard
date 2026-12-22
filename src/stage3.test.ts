import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseLanguage, clock, initLanguage, setLanguage, t } from "./i18n";
import { parseImportedLibrary } from "./importer";
import { emptyState, EXTENSION_ID, migrateLibrary, Playlist, starterLibrary, validLibrary, validSong } from "./model";
import { filterSongs } from "./music";
import { collectionView, mixerRows, quickEffects, transport } from "./panel";
import { NowPlaying, orderFor, position, validMessage } from "./queue";

vi.mock("@owlbear-rodeo/sdk", () => ({ default: {} }));

const song = { id: "a", name: "<Rain>", url: "/api/music/" + "a".repeat(64), volume: 50 };
const list: Playlist = { id: "mix", name: "Music", shuffle: false, repeat: "all",
  tracks: [song, { ...song, id: "b" }, { ...song, id: "c" }] };
const now: NowPlaying = {
  song, listId: list.id, title: list.name, index: 0, count: 3, shuffle: false,
  repeat: "all", instance: "one", paused: false, offset: 15, time: 0, duration: 30,
  seekable: true, failed: false,
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("library v1", () => {
  it("migrates old backups without translating users' names and round-trips shared audio references", () => {
    const old = starterLibrary("Music");
    const upgraded = migrateLibrary(parseImportedLibrary(old).library);
    expect(upgraded).toEqual({ ...old, effects: [], playlists: [], links: [] });
    upgraded.effects.push(song);
    upgraded.playlists.push(list);
    const restored = parseImportedLibrary(JSON.parse(JSON.stringify(upgraded))).library;
    expect(migrateLibrary(restored)).toEqual(upgraded);
    expect(restored.folders[0].name).toBe("Music");
    expect(new Set([restored.effects![0], ...restored.playlists![0].tracks].map(s => s.url))).toEqual(new Set([song.url]));
  });

  it("rejects invalid imported collections and duplicate IDs", () => {
    for (const extras of [{ playlists: [list, list] }, { effects: [song, song] }, { playlists: null },
      { playlists: [{ ...list, tracks: [song, song] }] }, { effects: [{ ...song, volume: 101 }] }]) {
      expect(validLibrary({ ...starterLibrary(), ...extras })).toBe(false);
    }
  });

  it.each(["https://suno.com/s/one", "https://music.youtube.com/watch?v=a", "https://youtu.be/abc",
    "https://www.youtube-nocookie.com/embed/abc", "javascript:alert(1)", "/api/music/bad",
    "https://example.org/track.mp3?X-Amz-Signature=test"])("excludes %s from the queue and effects", url => {
    const track = { ...song, url };
    expect(validSong(track)).toBe(false);
    expect(validMessage({ type: "TRIGGER", song: track })).toBe(false);
    expect(validMessage({ type: "START", list: { ...list, tracks: [track] } })).toBe(false);
  });
});

it("filters names by folder, orders numerically and keeps unknown lengths last", () => {
  const items = ["Гром 10", "Гром 2", "Лес"].map((name, i) => ({
    id: String(i), name, size: 32, format: "mp3", addedAt: 10 + i, folder: i === 2 ? "" : "FX",
  }));
  const times = new Map([["0", 15], ["2", 30]]);
  expect(filterSongs(items, " гРОМ ", "FX", "name", false, times)).toEqual([items[1], items[0]]);
  expect(filterSongs(items, "", "", "addedAt", true, times)).toEqual([...items].reverse());
  expect(filterSongs(items, "", "", "duration", true, times)).toEqual([items[2], items[0], items[1]]);
  expect(filterSongs(items, "", "", "duration", false, times)).toEqual([items[0], items[2], items[1]]);
  expect(filterSongs(items, "лес", "FX", "name", false, times)).toEqual([]);
});

it("uses the browser language initially and restores the local preference", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("document", { documentElement: { lang: "" } });
  vi.stubGlobal("navigator", { language: "ru-RU" });
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key), setItem: (key: string, v: string) => store.set(key,v) });
  expect(chooseLanguage(null, "de-DE")).toBe("en");
  expect(chooseLanguage("invalid", "ru")).toBe("ru");
  initLanguage();
  expect(t("Playlists")).toBe("Плейлисты");
  expect(starterLibrary(t("My scenes")).folders[0].name).toBe("Мои сцены");
  setLanguage("en");
  expect(store.get(EXTENSION_ID + "/language")).toBe("en");
  initLanguage();
  expect(document.documentElement.lang).toBe("en");
  expect(t("Playlists")).toBe("Playlists");
});

it("renders escaped titles and read-only player controls", () => {
  const library = migrateLibrary({ ...starterLibrary(), effects: [song] });
  expect(collectionView(library, "Effects", null)).toContain("&lt;Rain&gt;");
  expect(transport(now, false)).not.toContain("data-op");
  expect(transport(now, true)).toContain('data-op="PAUSE"');
  expect(transport(now, true)).not.toContain("<Rain>");
  expect(quickEffects([song])).toContain('data-quick="0"');
  expect(quickEffects([song])).toContain("&lt;Rain&gt;");
  expect(mixerRows(now, emptyState(), false)).not.toMatch(/<button|<input/);
  expect(mixerRows(now, emptyState(), true)).toContain('type="range"');
});

it("uses a permutation, keeping the current track on shuffle changes", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  expect(orderFor(list)).toEqual([0, 1, 2]);
  const shuffled = orderFor({ ...list, shuffle: true }, 2);
  expect(shuffled[0]).toBe(2);
  expect(shuffled.sort()).toEqual([0, 1, 2]);
});

it("caps elapsed position and freezes paused or failed clocks", () => {
  vi.spyOn(Date, "now").mockReturnValue(32000);
  expect(position(now)).toBe(30);
  expect(position({ ...now, paused: true })).toBe(15);
  expect(position({ ...now, failed: true })).toBe(15);
  expect(clock(124)).toBe("2:04");
  expect(clock(NaN)).toBe("–:––");
});

it("rejects bad control values, malformed snapshots and oversized UTF-8 messages", () => {
  const snapshot = { type: "NOW", current: now, revision: 1 };
  expect(validMessage(snapshot)).toBe(true);
  expect(validMessage({ ...snapshot, revision: -1 })).toBe(false);
  expect(validMessage({ ...snapshot, current: { ...now, index: now.count } })).toBe(false);
  expect(validMessage({ type: "VOLUME", value: Infinity })).toBe(false);
  expect(validMessage({ type: "SEEK", value: -1 })).toBe(false);
  expect(validMessage({ type: "START", list: { ...list, tracks: [] } })).toBe(false);
  const tracks = Array.from({ length: 70 }, (_, id) => ({ ...song, id: String(id), name: "Я".repeat(80) }));
  expect(validMessage({ type: "START", list: { ...list, tracks } })).toBe(false);
});
