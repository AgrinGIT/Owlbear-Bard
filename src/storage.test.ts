import { afterEach, expect, it, vi } from "vitest";
import { LIBRARY_KEY, MASTER_KEY, migrateLibrary, starterLibrary } from "./model";
import { loadLibrary, saveLibrary } from "./storage";

afterEach(() => { vi.unstubAllGlobals(); });

it("isolates IndexedDB and fallback storage from Ambient Forge on the same origin", async () => {
  const old = JSON.stringify(starterLibrary());
  const values = new Map([["ambient-forge", old]]);
  const open = vi.fn(() => { throw new Error("IndexedDB unavailable"); });
  vi.stubGlobal("indexedDB", { open });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  expect(await loadLibrary()).not.toEqual(JSON.parse(old));
  const library = starterLibrary();
  await saveLibrary(library);
  expect(await loadLibrary()).toEqual(library);
  expect(open).toHaveBeenCalledWith(LIBRARY_KEY, 1);
  expect(values.get(LIBRARY_KEY)).toBe(JSON.stringify(library));
  expect(values.get("ambient-forge")).toBe(old);
  expect(values.has(MASTER_KEY)).toBe(false);
});

it("allows the listener panel to start with storage blocked and reports a failed save", async () => {
  vi.stubGlobal("indexedDB", undefined);
  vi.stubGlobal("localStorage", undefined);
  const library = await loadLibrary("Temporary");
  expect(library.folders[0].name).toBe("Temporary");
  await expect(saveLibrary(library)).rejects.toThrow();
});

it("can commit to IndexedDB when localStorage is denied", async () => {
  vi.stubGlobal("localStorage", undefined);
  const put = vi.fn(() => queueMicrotask(() => transaction.oncomplete()));
  const transaction = { objectStore: () => ({ put }), oncomplete: () => {} };
  const close = vi.fn();
  vi.stubGlobal("indexedDB", { open() {
    const request = { result: { transaction: () => transaction, close }, onsuccess: () => {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  } });
  const library = starterLibrary();
  await saveLibrary(library);
  expect(put).toHaveBeenCalledWith(library, "main");
  expect(close).toHaveBeenCalledOnce();
});

it("restores saved links from the browser backup without losing playlists or effects", async () => {
  vi.stubGlobal("indexedDB", undefined);
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
  });
  const library = migrateLibrary(starterLibrary());
  const song = { id: "theme", url: "https://example.org/music.mp3", volume: 50, name: "Theme" };
  library.effects.push(song);
  library.playlists.push({ id: "list", name: "Test", shuffle: false, repeat: "off", tracks: [song] });
  library.links.push({ id: "link", name: "Тема", folder: "Город", addedAt: 1234, url: song.url });
  await saveLibrary(library);
  expect(migrateLibrary(await loadLibrary())).toEqual(library);
});
