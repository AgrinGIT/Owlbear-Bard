import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNEL, LOCAL_CHANNEL, MASTER_KEY, Scene, emptyState } from "./model";

const sdk = vi.hoisted(() => ({
  role: "GM" as "GM" | "PLAYER",
  sendMessage: vi.fn(),
  ready: null as null | (() => Promise<void>),
  handlers: {} as Record<string, (event: { data: unknown }) => void>,
}));

vi.mock("@owlbear-rodeo/sdk", () => ({
  default: {
    onReady: (callback: () => Promise<void>) => { sdk.ready = callback; },
    player: { getRole: async () => sdk.role },
    broadcast: {
      onMessage: (channel: string, callback: (event: { data: unknown }) => void) => { sdk.handlers[channel] = callback; },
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
function local(data: unknown) { sdk.handlers[LOCAL_CHANNEL]({ data }); }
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
      "io.github.agringit.owlbear-bard/local", "io.github.agringit.owlbear-bard/sync",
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
