import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNEL, LOCAL_CHANNEL, MASTER_KEY, Scene, emptyState } from "./model";

const sdk = vi.hoisted(() => ({
  role: "GM" as "GM" | "PLAYER",
  sendMessage: vi.fn(),
  ready: null as null | (() => Promise<void>),
  handlers: {} as Record<string, (event: { data: unknown; connectionId?: string }) => void>,
}));

vi.mock("@owlbear-rodeo/sdk", () => ({
  default: {
    onReady: (callback: () => Promise<void>) => { sdk.ready = callback; },
    player: { getRole: async () => sdk.role, getConnectionId: async () => "local" },
    party: { getPlayers: async () => [{ role: "GM", connectionId: "host" }], onChange: vi.fn() },
    broadcast: {
      onMessage: (channel: string, callback: (event: { data: unknown; connectionId?: string }) => void) => { sdk.handlers[channel] = callback; },
      sendMessage: sdk.sendMessage,
    },
  },
}));

class FakeAudio {
  static instances: FakeAudio[] = [];
  readonly listeners = new Map<string, () => void>();
  volume = 1;
  muted = false;
  loop = false;
  preload = "";
  readyState = 1;
  seekable = { length: 1 };
  load() {}
  duration = 60;
  currentTime = 0;
  paused = true;
  playCalls = 0;

  constructor(readonly src: string) { FakeAudio.instances.push(this); }
  addEventListener(name: string, callback: () => void) { this.listeners.set(name, callback); }
  emit(name: string) { this.listeners.get(name)?.(); }
  play() { this.paused = false; this.playCalls += 1; return Promise.resolve(); }
  pause() { this.paused = true; }
  removeAttribute(_name: string) { /* no-op */ }
}

class FakeYouTubePlayer {
  static instances: FakeYouTubePlayer[] = [];
  volume = 100;
  muted = false;
  playCalls = 0;
  readonly onReady: () => void;

  constructor(_host: HTMLElement, options: { events: { onReady: () => void } }) {
    this.onReady = options.events.onReady;
    FakeYouTubePlayer.instances.push(this);
  }
  playVideo() { this.playCalls += 1; }
  pauseVideo() { /* no-op */ }
  stopVideo() { /* no-op */ }
  destroy() { /* no-op */ }
  setVolume(value: number) { this.volume = value; }
  mute() { this.muted = true; }
  unMute() { this.muted = false; }
  seekTo(_seconds: number, _allowSeekAhead: boolean) { /* no-op */ }
}

const scene = (id: string, youtube = false): Scene => ({
  id, folderId: "folder", name: id, icon: "♫", color: "#8b6ff7",
  volume: 100, fadeIn: 0, fadeOut: 2,
  tracks: [{
    id, name: id,
    url: youtube ? `https://www.youtube.com/watch?v=${id.repeat(11)}` : `https://example.com/${id}.mp3`,
    kind: youtube ? "youtube" : "audio", volume: 100, muted: false,
    loop: true, delayMin: 0, delayMax: 0,
  }],
});

let revision: number;
function state(scenes: Scene[]) {
  revision += 1;
  sdk.handlers[CHANNEL]({ data: {
    type: "STATE",
    state: {
      ...emptyState(), revision, updatedAt: Date.now(),
      active: scenes.map(item => ({ scene: item, startedAt: 1_000 })),
    },
  } });
}
function local(data: unknown) { sdk.handlers[LOCAL_CHANNEL]({ data, connectionId: "local" }); }
async function flush() { await Promise.resolve(); await Promise.resolve(); }

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(10_000));
  sdk.ready = null;
  sdk.sendMessage.mockClear();
  sdk.handlers = {};
  FakeAudio.instances = [];
  FakeYouTubePlayer.instances = [];
  revision = 0;
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  });
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("YT", { Player: FakeYouTubePlayer });
  vi.stubGlobal("document", {
    createElement: () => ({ style: { cssText: "" }, remove: () => undefined }),
    getElementById: () => ({ append: () => undefined }),
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});

async function startBackground(role: "GM" | "PLAYER" = "GM") {
  sdk.role = role;
  await import("./background");
  const ready = sdk.ready;
  if (!ready) throw new Error("Background did not register onReady");
  await ready();
  local({ type: "UNLOCK" });
  await flush();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("background playback", () => {
  it("plays the same uploaded file in two scenes for a player, with independent gains and fades", async () => {
    await startBackground("PLAYER");
    const one = scene("a"), two = scene("b");
    const url = "/api/music/" + "a".repeat(64);
    one.tracks[0].url = two.tracks[0].url = url;
    two.tracks[0].volume = 50;
    state([one, two]);
    const copies = FakeAudio.instances.filter(item => item.src === url);
    expect(copies).toHaveLength(2);
    for (const audio of copies) {
      audio.emit("loadedmetadata");
      expect(audio.loop).toBe(true);
      expect(audio.paused).toBe(false);
    }
    expect(copies[1].volume).toBeCloseTo(0.4);
    state([two]);
    vi.advanceTimersByTime(2300);
    expect(copies[0].paused).toBe(true);
    expect(copies[1].playCalls).toBe(1);
    expect(copies[1].paused).toBe(false);
  });

  it("does not request Suno pages from imported or remote scenes", async () => {
    await startBackground("PLAYER");
    const mix = scene("a");
    mix.tracks[0].url = "https://suno.com/s/test";
    state([mix]);
    expect(FakeAudio.instances.some(audio => audio.src.includes("suno.com"))).toBe(false);
  });

  it("requests and returns the GM mix on the Bard room channel", async () => {
    await startBackground();
    expect(Object.keys(sdk.handlers).sort()).toEqual([
      "io.github.agringit.owlbear-bard/local", "io.github.agringit.owlbear-bard/music", "io.github.agringit.owlbear-bard/sync",
    ]);
    expect(sdk.sendMessage).toHaveBeenCalledWith(CHANNEL, { type: "REQUEST_STATE" }, { destination: "ALL" });
    state([scene("a")]);
    sdk.handlers[CHANNEL]({ data: { type: "REQUEST_STATE" } });
    expect(sdk.sendMessage).toHaveBeenLastCalledWith(CHANNEL, {
      type: "STATE", state: expect.objectContaining({ revision: 1, active: [{ scene: scene("a"), startedAt: 1000 }] }),
    }, { destination: "ALL" });
  });

  it("keeps player audio silent in GM mode and ignores older room states", async () => {
    await startBackground("PLAYER");
    const active = [{ scene: scene("a"), startedAt: 1000 }];
    const send = (revision: number, scope: "LOCAL" | "GLOBAL") => sdk.handlers[CHANNEL]({
      data: { type: "STATE", state: { ...emptyState(), revision, active, scope } },
    });
    send(2, "LOCAL");
    send(1, "GLOBAL");
    expect(FakeAudio.instances.some(item => item.src.startsWith("https:"))).toBe(false);
    send(3, "GLOBAL");
    const audio = FakeAudio.instances.find(item => item.src.endsWith("/a.mp3"))!;
    audio.emit("loadedmetadata");
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBe(9);
    sdk.sendMessage.mockClear();
    sdk.handlers[CHANNEL]({ data: { type: "REQUEST_STATE" } });
    expect(sdk.sendMessage).not.toHaveBeenCalled();
  });

  it("multiplies track, scene and local volume without replaying or accepting stale settings", async () => {
    await startBackground();
    const mix = scene("a");
    mix.volume = 50;
    mix.tracks[0].volume = 25;
    state([mix]);
    const audio = FakeAudio.instances.find(item => item.src.endsWith("/a.mp3"))!;
    audio.emit("loadedmetadata");
    expect(audio.volume).toBeCloseTo(0.1);
    local({ type: "MASTER", volume: 40, muted: false, revision: 2 });
    local({ type: "MASTER", volume: 90, muted: true, revision: 1 });
    vi.advanceTimersByTime(200);
    expect(audio.volume).toBeCloseTo(0.05);
    expect(audio.muted).toBe(false);
    expect(audio.playCalls).toBe(1);
    expect(JSON.parse(localStorage.getItem(MASTER_KEY)!)).toEqual({ volume: 40, muted: false });
  });

  it("resumes a paused mix at the previous position without replacing its audio", async () => {
    await startBackground();
    const mix = scene("a");
    state([mix]);
    const audio = FakeAudio.instances.find(item => item.src.endsWith("/a.mp3"))!;
    audio.emit("loadedmetadata");
    const paused = {
      ...emptyState(), status: "paused", revision: 2, pausedAt: Date.now(),
      active: [{ scene: mix, startedAt: 1000 }],
    };
    sdk.handlers[CHANNEL]({ data: { type: "STATE", state: paused } });
    expect(audio.paused).toBe(true);
    vi.advanceTimersByTime(3000);
    sdk.handlers[CHANNEL]({ data: {
      type: "STATE", state: { ...emptyState(), revision: 3, active: [{ scene: mix, startedAt: 4000 }] },
    } });
    expect(FakeAudio.instances.filter(item => item.src.endsWith("/a.mp3"))).toEqual([audio]);
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBe(9);
    expect(audio.playCalls).toBe(2);
  });

  it("keeps other audio playing and fades only the stopped scene", async () => {
    await startBackground();
    state([scene("a"), scene("b")]);
    await flush();
    const [first, second] = FakeAudio.instances.filter(item => item.src.startsWith("https:"));
    first.emit("loadedmetadata");
    second.emit("loadedmetadata");
    state([scene("b")]);
    expect(second.playCalls).toBe(1);
    expect(second.paused).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(first.volume).toBeLessThan(second.volume);
    vi.advanceTimersByTime(1_200);
    expect(first.paused).toBe(true);
    expect(second.paused).toBe(false);
  });

  it("removes an old fade before rapidly restarting the same audio", async () => {
    await startBackground();
    state([scene("a")]);
    await flush();
    const first = FakeAudio.instances.find(item => item.src.endsWith("/a.mp3"))!;
    first.emit("loadedmetadata");
    state([]);
    vi.advanceTimersByTime(200);
    expect(first.paused).toBe(false);
    state([scene("a")]);
    await flush();
    const second = FakeAudio.instances.filter(item => item.src.endsWith("/a.mp3"))[1];
    second.emit("loadedmetadata");
    expect(first.paused).toBe(true);
    expect(second.paused).toBe(false);
  });

  it("does not replay an unaffected YouTube track and hard-mutes it at zero", async () => {
    await startBackground();
    state([scene("a", true), scene("b", true)]);
    await flush();
    const [first, second] = FakeYouTubePlayer.instances;
    first.onReady();
    second.onReady();
    state([scene("b", true)]);
    expect(second.playCalls).toBe(1);
    local({ type: "MASTER", volume: 0, muted: false, revision: 1 });
    vi.advanceTimersByTime(200);
    expect(second.volume).toBe(0);
    expect(second.muted).toBe(true);
  });
});

describe("independent soundtrack and effects", () => {
  const channel = "io.github.agringit.owlbear-bard/music";
  const song = { id: "a", name: "Rain", url: "/api/music/" + "a".repeat(64), volume: 50 };
  const list = { id: "l", name: "Mix", tracks: [song, { ...song, id: "b", volume: 100 }], shuffle: false, repeat: "off" };
  const send = (data: unknown, connectionId = "local") => sdk.handlers[channel]({ data, connectionId });
  const latest = () => sdk.sendMessage.mock.calls.filter(([c, msg]) => c === channel && msg.type === "NOW").at(-1)![1];
  const current = () => FakeAudio.instances.at(-1)!;

  it("advances once in the background, fades, and never restarts scenes or repeats a finished queue", async () => {
    await startBackground();
    state([scene("ambient")]);
    const bed = current();
    bed.emit("loadedmetadata");
    send({ type: "START", list });
    const a = current();
    a.emit("loadedmetadata");
    a.emit("playing");
    vi.advanceTimersByTime(500);
    expect(a.volume).toBeCloseTo(0.4);
    a.currentTime = 59.8;
    a.emit("timeupdate");
    const b = current();
    expect(b).not.toBe(a);
    a.emit("ended");
    expect(latest().current.song.id).toBe("b");
    b.emit("loadedmetadata");
    b.emit("playing");
    vi.advanceTimersByTime(200);
    expect(a.volume).toBeGreaterThan(0);
    expect(b.volume).toBeGreaterThan(0);
    vi.advanceTimersByTime(300);
    expect(a.paused).toBe(true);
    b.emit("ended");
    expect(latest().current).toBeNull();
    expect(bed.playCalls).toBe(1);
    expect(bed.paused).toBe(false);
  });

  it("seeks, pauses and adjusts volume in place, handles both repeat modes and manual navigation", async () => {
    await startBackground();
    send({ type: "START", list });
    const a = current();
    a.emit("loadedmetadata");
    a.emit("playing");
    send({ type: "PAUSE" });
    send({ type: "SEEK", value: 14 });
    expect(a.paused).toBe(true);
    expect(a.currentTime).toBe(14);
    vi.advanceTimersByTime(600);
    send({ type: "RESUME" });
    send({ type: "VOLUME", value: 25 });
    expect(a.volume).toBeCloseTo(0.2);
    expect(a.playCalls).toBe(2);
    send({ type: "REPEAT" });
    send({ type: "PREVIOUS" });
    expect(latest().current.index).toBe(1);
    current().emit("ended");
    expect(latest().current.index).toBe(0);
    send({ type: "REPEAT" });
    const instance = latest().current.instance;
    current().emit("ended");
    expect(latest().current.instance).not.toBe(instance);
    expect(latest().current.index).toBe(0);
    send({ type: "NEXT" });
    send({ type: "SHUFFLE" });
    expect(latest().current.song.id).toBe("b");
    expect(latest().current.shuffle).toBe(true);
  });

  it("overlays one-shots with independent gains, applies master to both and does not replay hits on query", async () => {
    await startBackground();
    send({ type: "START", list });
    const a = current();
    a.emit("loadedmetadata");
    a.emit("playing");
    send({ type: "TRIGGER", song: { ...song } });
    const effect = current();
    send({ type: "LEVEL", song: { ...song, volume: 10 } });
    expect(effect.volume).toBeCloseTo(0.08);
    local({ type: "MASTER", volume: 40, muted: false });
    vi.advanceTimersByTime(550);
    expect(effect.volume).toBeCloseTo(0.04);
    expect(a.volume).toBeCloseTo(0.2);
    effect.emit("ended");
    expect(effect.paused).toBe(true);
    send({ type: "QUERY" }, "guest");
    expect(sdk.sendMessage.mock.calls.filter(([, m]) => m.type === "HIT")).toHaveLength(1);
    expect(a.playCalls).toBe(1);
    expect(a.paused).toBe(false);
  });

  it("confines audition to the GM connection and ignores completion of a replaced preview", async () => {
    await startBackground();
    const audition = (id: string) => ({ type: "PREVIEW", scene: {
      ...scene("audition"), tracks: [{ ...scene(id).tracks[0], loop: false }],
    } });
    sdk.handlers[LOCAL_CHANNEL]({ data: audition("foreign"), connectionId: "other" });
    expect(FakeAudio.instances).toHaveLength(1);
    local(audition("first"));
    const first = current();
    first.emit("loadedmetadata");
    local(audition("second"));
    const second = current();
    second.emit("loadedmetadata");
    first.emit("ended");
    expect(second.paused).toBe(false);
    second.emit("ended");
    expect(second.paused).toBe(true);
    expect(sdk.sendMessage).toHaveBeenLastCalledWith(LOCAL_CHANNEL,
      { type: "PREVIEW_DONE", id: "second", failed: false }, { destination: "LOCAL" });
    expect(sdk.sendMessage.mock.calls.some(([, m]) => m.type === "NOW" || m.type === "HIT")).toBe(false);
  });

  it("reserves upcoming files locally during edits and releases them at stop", async () => {
    await startBackground();
    const second = { ...song, url: "/api/music/" + "b".repeat(64), id: "b" };
    send({ type: "START", list: { ...list, tracks: [song, second] } });
    send({ type: "QUERY" });
    expect(sdk.sendMessage).toHaveBeenCalledWith(LOCAL_CHANNEL,
      { type: "QUEUE_FILES", urls: [song.url, second.url] }, { destination: "LOCAL" });
    const room = sdk.sendMessage.mock.calls.filter(([, , options]) => options.destination === "ALL");
    expect(JSON.stringify(room)).not.toContain(second.url);
    send({ type: "STOP" });
    expect(sdk.sendMessage).toHaveBeenCalledWith(LOCAL_CHANNEL,
      { type: "QUEUE_FILES", urls: [] }, { destination: "LOCAL" });
  });

  it("clears the audition when the browser denies playback", async () => {
    await startBackground();
    const track = { ...scene("denied").tracks[0], loop: false };
    local({ type: "PREVIEW", scene: { ...scene("audition"), tracks: [track] } });
    const audio = current();
    vi.spyOn(audio, "play").mockRejectedValueOnce(new Error("NotAllowedError"));
    audio.emit("loadedmetadata");
    await flush();
    expect(sdk.sendMessage).toHaveBeenLastCalledWith(LOCAL_CHANNEL,
      { type: "PREVIEW_DONE", id: "denied", failed: true }, { destination: "LOCAL" });
  });

  it("ignores seeks for unseekable streams and does not advance on failure", async () => {
    await startBackground();
    send({ type: "START", list });
    const stream = current();
    stream.seekable.length = 0;
    stream.emit("loadedmetadata");
    send({ type: "SEEK", value: 10 });
    expect(stream.currentTime).toBe(0);
    stream.emit("error");
    expect(latest().current.failed).toBe(true);
    expect(latest().current.index).toBe(0);
    send({ type: "NEXT" });
    expect(latest().current.failed).toBe(false);
  });

  it("rejects remote commands, non-GM events, player preview and stale state, joins at the current position", async () => {
    await startBackground();
    send({ type: "START", list }, "guest");
    expect(FakeAudio.instances).toHaveLength(1);
    send({ type: "START", list });
    const snapshot = structuredClone(latest());
    await startBackground("PLAYER");
    const count = FakeAudio.instances.length;
    send(snapshot, "guest");
    send({ type: "START", list });
    local({ type: "PREVIEW", scene: scene("x") });
    expect(FakeAudio.instances.length).toBe(count);
    vi.advanceTimersByTime(4500);
    send(snapshot, "host");
    const a = current();
    a.emit("loadedmetadata");
    expect(a.currentTime).toBeCloseTo(4.5);
    send({ ...snapshot, current: null }, "host");
    expect(a.paused).toBe(false);
    send({ ...snapshot, revision: snapshot.revision + 1, current: { ...snapshot.current, paused: true, offset: 8 } }, "host");
    expect(a.paused).toBe(true);
    expect(a.currentTime).toBeCloseTo(8);
  });
});
