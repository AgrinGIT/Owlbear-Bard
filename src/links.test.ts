import { expect, it, vi } from "vitest";
import { embedUrl, filterLinks } from "./links";
import { parseImportedLibrary } from "./importer";
import { libraryBackup, migrateLibrary, savedUrl, shareable, starterLibrary, validLibrary } from "./model";

vi.mock("@owlbear-rodeo/sdk", () => ({ default: {} }));

const link = { id: "rain", name: "Дождь", folder: "Город", addedAt: 10, url: "https://audio.example/rain.ogg" };
const video = "https://www.youtube.com/watch?v=abcdefghijk";

it("normalizes YouTube variants without tracking and never shares the video with the room", () => {
  for (const url of [video, "https://youtu.be/abcdefghijk?si=abc", "https://music.youtube.com/watch?v=abcdefghijk&t=3",
    "https://youtube.com/shorts/abcdefghijk"]) {
    expect(savedUrl(url)).toBe(video);
    expect(embedUrl(url)).toBe("https://www.youtube-nocookie.com/embed/abcdefghijk");
    expect(shareable(url)).toBe(false);
  }
  expect(embedUrl("https://youtube.com.example.org/watch?v=abcdefghijk")).toBeNull();
});

it("keeps both Suno link forms private and normalizes public Dropbox URLs", () => {
  for (const path of ["s/abc123", "song/a-b-c"]) {
    const url = "https://suno.com/" + path;
    expect(savedUrl(url + "?utm_source=share")).toBe(url);
    expect(shareable(url)).toBe(false);
    expect(embedUrl(url)).toBeNull();
  }
  expect(savedUrl("https://www.dropbox.com/s/file.mp3?dl=0")).toBe("https://www.dropbox.com/s/file.mp3?raw=1");
});

it.each(["javascript:alert(1)", "http://example.com/music", "https://user:pass@example.com/audio",
  "https://www.dropbox.com/audio?rlkey=secret", "https://suno.com/s/", "https://suno.com/s/x/y",
  "https://youtu.be/short", "https://youtube.com/watch?v=invalid", "https://a.local/path",
  "https://a.example/foo#secret", "https://a.example/a?token=secret", "/api/music/" + "0".repeat(64)])(
  "rejects unsafe or malformed saved URLs %s", value => expect(savedUrl(value)).toBeNull());

it("round-trips saved links, prevents duplicate IDs and URLs, and preserves older collections", () => {
  const library = migrateLibrary(starterLibrary());
  expect(library.links).toEqual([]);
  library.links.push(link, { ...link, id: "two", url: video });
  expect(migrateLibrary(parseImportedLibrary(JSON.parse(JSON.stringify(library))).library)).toEqual(library);
  expect(validLibrary({ ...library, links: [link, { ...link, id: "two" }] })).toBe(false);
  expect(validLibrary({ ...library, links: [link, { ...link, url: video }] })).toBe(false);
  expect(validLibrary({ ...library, links: [{ ...link, token: "private" }] })).toBe(false);
  expect(validLibrary({ ...library, links: [{ ...link, url: "javascript:alert(1)" }] })).toBe(false);
});

it("searches by title, filters folders and sorts by date and title without mutating links", () => {
  const next = { ...link, id: "wind", name: "Ветер", addedAt: 20, folder: "Лес" };
  const links = [link, next];
  expect(filterLinks(links, "ДОЖ", "Город", "date")).toEqual([link]);
  expect(filterLinks(links, "", "Лес", "name")).toEqual([next]);
  expect(filterLinks(links, "", "", "date")).toEqual([next, link]);
  expect(filterLinks(links, "", "", "name")).toEqual([next, link]);
  expect(links[0]).toBe(link);
});

it("exports only v1 library fields, preserves R2 paths and blocks legacy secret parameters", () => {
  const library = migrateLibrary(starterLibrary());
  library.links.push(link, { ...link, id: "video", url: video });
  const track = { id: "rain", name: "Rain", volume: 50, url: "/api/music/" + "a".repeat(64) };
  library.effects.push(track);
  const expected = JSON.parse(JSON.stringify(library));
  Object.assign(track, { session: "private", grant: "private" });
  Object.assign(library, { code: "private" });
  expect(JSON.parse(libraryBackup(library)!)).toEqual(expected);
  track.url = "https://audio.example/rain.mp3?auth=private";
  expect(libraryBackup(library)).toBeNull();
  expect(track.url).toContain("auth=private");
});
