import { Pace, Requests } from "./pace";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alignAudio, broadcast, elect, Room } from "./room";
import { isHealth, mediaIssue } from "./health";
import { validMessage } from "./queue";
import { MAX_SYNC_MESSAGE_BYTES, syncMessageSize, emptyState, migrateLibrary, publicMix, Scene, shareable, starterLibrary } from "./model";
import { parseImportedLibrary } from "./importer";

const send = vi.hoisted(() => vi.fn());
vi.mock("@owlbear-rodeo/sdk", () => ({ default: {
  player: { getId: async () => "2", getConnectionId: async () => "player", getRole: async () => "PLAYER", onChange: vi.fn() },
  party: { getPlayers: async () => [{ id: "1", role: "GM", connectionId: "host" }], onChange: vi.fn() },
  broadcast: { sendMessage: send },
} }));

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); send.mockClear(); });

describe("room clock and membership", () => {
  it("chooses the same connection for any roster ordering and handles multiple tabs", () => {
    const players = [{ id: "a", connectionId: "p", role: "PLAYER" as const },
      { id: "c", connectionId: "first", role: "GM" as const },
      { id: "b", connectionId: "y", role: "GM" as const },
      { id: "b", connectionId: "x", role: "GM" as const }];
    expect(elect(players)).toBe("x");
    expect(elect(players.reverse())).toBe("x");
    expect(elect([])).toBeUndefined();
  });

  it("recovers after initial SDK failure without replaying a failed broadcast", async () => {
    vi.useFakeTimers();
    const room = new Room();
    vi.spyOn(room, "refresh").mockRejectedValueOnce(new Error("offline"));
    const waiting = vi.fn();
    const started = room.start(waiting);
    send.mockRejectedValueOnce(new Error("offline"));
    expect(await broadcast("music", { type: "NEXT" }, { destination: "LOCAL" })).toBe(false);
    expect(waiting).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5000);
    await started;
    expect(room.leader).toBe("host");
    expect(send).toHaveBeenCalledOnce();
  });

  it("uses the RTT midpoint, rejects forged responses, duplicate probes and excessive latency", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    const room = new Room();
    await room.start();
    const sample = vi.fn();
    room.probe();
    const reply = { type: "CLOCK", id: send.mock.calls.at(-1)![1].id, time: 12100, revision: 9 };
    vi.advanceTimersByTime(200);
    room.clock(reply, "player", 0, sample);
    room.clock({ ...reply, id: "other" }, "host", 0, sample);
    expect(room.offset).toBe(0);
    room.clock(reply, "host", 0, sample);
    expect(room.now()).toBe(12200);
    room.clock(reply, "host", 0, sample);
    vi.advanceTimersByTime(4000);
    room.probe();
    vi.advanceTimersByTime(4000);
    room.clock({ ...reply, id: send.mock.calls.at(-1)![1].id }, "host", 0, sample);
    expect(sample).toHaveBeenCalledExactlyOnceWith(9, true);
    expect(room.offset).toBe(2000);
  });

  it("corrects significant drift with a cooldown and lets user seeks bypass it", () => {
    vi.useFakeTimers();
    const audio = { currentTime: 10, duration: 60, seekable: { length: 1 } } as HTMLAudioElement;
    alignAudio(audio, 11, false);
    expect(audio.currentTime).toBe(10);
    alignAudio(audio, 15, false);
    expect(audio.currentTime).toBe(15);
    alignAudio(audio, 20, false);
    expect(audio.currentTime).toBe(15);
    vi.advanceTimersByTime(8100);
    alignAudio(audio, 20, false);
    expect(audio.currentTime).toBe(20);
    alignAudio(audio, 20.5, true);
    expect(audio.currentTime).toBe(20.5);
    audio.currentTime = 59.8;
    vi.advanceTimersByTime(8100);
    alignAudio(audio, 0.1, false, true);
    expect(audio.currentTime).toBe(59.8);
  });
});

describe("public projection and legacy compatibility", () => {
  it.each(["https://host.example/s?token=abc", "https://host.example/a?custom_key=x",
    "https://user:password@example.com/a", "https://host.example/a#token", "http://localhost/file",
    "https://127.0.0.1/track", "https://host.local/track", "https://youtu.be/demo", "https://suno.ai/s/demo"])(
    "does not share %s", url => expect(shareable(url)).toBe(false));

  it("reserves space for the command serial before accepting a playlist", () => {
    const song = { id: "one", name: "one", url: "https://example.com/one", volume: 80 };
    const packet = { type: "START", list: { id: "list", name: "List", shuffle: false, repeat: "off", tracks: [song] }, extra: "" };
    expect(validMessage(packet)).toBe(true);
    packet.extra = "a".repeat(MAX_SYNC_MESSAGE_BYTES - syncMessageSize(packet));
    expect(syncMessageSize(packet)).toBe(MAX_SYNC_MESSAGE_BYTES);
    expect(validMessage(packet)).toBe(false);
  });

  it("preserves v1 YouTube tracks on import but excludes private metadata and unavailable sources from the mix", () => {
    const old = starterLibrary();
    const track = { id: "video", name: "YouTube", url: "https://youtu.be/abcdef", kind: "youtube" as const,
      volume: 80, muted: false, loop: true, delayMin: 0, delayMax: 0 };
    const scene: Scene = { id: "test", name: "Scene", folderId: old.folders[0].id, icon: "!", color: "#000000",
      volume: 80, fadeIn: 1, fadeOut: 2, tracks: [track, { ...track, id: "audio", name: "Birds", kind: "audio",
        url: "https://example.com/birds.ogg" }] };
    old.scenes.push(scene);
    const data = migrateLibrary(parseImportedLibrary(old).library);
    expect(data.scenes[0].tracks[0]).toEqual(track);
    expect(data.playlists).toEqual([]);
    const mix = publicMix({ ...emptyState(), active: [{ scene: { ...scene, ...{ secret: "private" } }, startedAt: 20 }] });
    expect(mix.active[0].scene.tracks.map(t => t.id)).toEqual(["audio"]);
    expect(JSON.stringify(mix)).not.toMatch(/private|youtu/i);
    expect(JSON.stringify(mix)).not.toContain(old.folders[0].id);
  });
});

describe("local playback diagnostics", () => {
  it.each([[401, "session"], [403, "session"], [404, "missing"], [503, "network"], [200, "codec"]])(
    "checks uploaded audio status %i with a same-origin HEAD request", async (status, expected) => {
      const url = "/api/music/" + "1".repeat(64);
      const fetcher = vi.fn(async () => new Response(null, { status: Number(status) }));
      vi.stubGlobal("fetch", fetcher);
      expect(await mediaIssue(url, 4)).toBe(expected);
      expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({ method: "HEAD", redirect: "error" }));
    });
  it("does not probe external audio links or include arbitrary messages in status", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const url = "https://example.com/audio";
    expect(await mediaIssue(url, 2)).toBe("network");
    expect(await mediaIssue(url, 3)).toBe("codec");
    expect(await mediaIssue(url, undefined, new DOMException("blocked", "NotAllowedError"))).toBe("blocked");
    expect(fetcher).not.toHaveBeenCalled();
    expect(isHealth({ type: "HEALTH", issue: url, enabled: true })).toBe(false);
    expect(isHealth({ type: "HEALTH", issue: "session", enabled: true })).toBe(true);
  });
});

it("coalesces rapid slider changes without losing the last value or replaying across roles", () => {
  vi.useFakeTimers();
  const pace = new Pace();
  const send = vi.fn();
  for (let i = 0; i < 1000; i++) {
    for (const key of ["SEEK", "VOLUME"]) pace.run(key, 180, () => send(key, i));
    vi.advanceTimersByTime(1);
  }
  vi.advanceTimersByTime(180);
  expect(send).toHaveBeenCalledTimes(14);
  expect(send).toHaveBeenCalledWith("SEEK", 999);
  expect(send).toHaveBeenCalledWith("VOLUME", 999);
  pace.run("SEEK", 180, () => send("stale"));
  pace.clear();
  vi.advanceTimersByTime(200);
  expect(send).not.toHaveBeenCalledWith("stale");
});

it("backs off repeated failed requests and suppresses duplicates", async () => {
  vi.useFakeTimers();
  const requests = new Requests();
  const send = vi.fn(async () => false);
  for (let i = 0; i < 100; i++) {
    await requests.send("sync", 1000, send);
    vi.advanceTimersByTime(100);
  }
  expect(send).toHaveBeenCalledTimes(3);
});

it("flushes only the last pending position when the panel goes away", () => {
  vi.useFakeTimers();
  const pace = new Pace();
  const send = vi.fn();
  for (let value = 0; value <= 100; ++value) pace.run("SEEK", 180, () => send(value));
  pace.flush();
  pace.flush();
  vi.advanceTimersByTime(500);
  expect(send.mock.calls).toEqual([[0], [100]]);
});

it("subtracts the GM batching delay from the round-trip estimate", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  const room = new Room();
  await room.start();
  room.probe();
  const id = send.mock.calls.at(-1)![1].id;
  vi.advanceTimersByTime(600);
  const sample = vi.fn();
  const packet = { type: "CLOCK", replies: [{ id: "another", wait: 100 }, { id, wait: 400 }], time: 12500, revision: 7 };
  room.clock(packet, "host", 0, sample);
  room.clock(packet, "host", 0, sample);
  expect(room.offset).toBe(2000);
  expect(sample).toHaveBeenCalledExactlyOnceWith(7, true);
});
