import { alignAudio, broadcast, Room } from "./room";
import { failed, loading, playing, report, resetHealth } from "./health";
import { Pace } from "./pace";
const replies = new Pace();
import { Deck } from "./deck";
import OBR from "@owlbear-rodeo/sdk";
import {
  CHANNEL, LOCAL_CHANNEL, MASTER_KEY, ActiveScene, PlaybackState, Scene, SyncMessage, Track, publicMix, shareable,
  emptyState, masterShouldMute, normalizeAudioUrl, sourceKind, validLocalMessage, validSyncMessage,
} from "./model";

const room = new Room();

type Runtime = {
  key: string;
  scene: Scene;
  track: Track;
  startedAt: number;
  preview: boolean;
  source: string;
  audio: HTMLAudioElement;
  fade?: number;
  start?: number;
  retry?: number;
  settle?: number;
  ready: boolean;
  gain: number;
  paused: boolean;
  playbackRequested?: boolean;
  retiring: boolean;
  destroyed: boolean;
};

const runtimes = new Map<string, Runtime>();
const liveRuntimes = new Set<Runtime>();
let current = emptyState();
let master = { volume: 80, muted: false };
let masterLevel = 0.8;
let masterFade: number | undefined;
let lastMasterRevision = 0;
let audioUnlocked = false;
let deck: Deck;

function loadMaster() {
  try {
    const value = JSON.parse(localStorage.getItem(MASTER_KEY) || "null") as typeof master | null;
    if (value && typeof value.volume === "number" && value.volume >= 0 && value.volume <= 100 && typeof value.muted === "boolean") {
      master = value;
    }
  } catch { /* ignored */ }
  masterLevel = master.muted ? 0 : master.volume / 100;
}

function trackSource(track: Track): string {
  const kind = sourceKind(track);
  const url = kind === "audio" ? normalizeAudioUrl(track.url) : track.url.trim();
  return `${kind}:${url}`;
}

function runtimeVolume(runtime: Runtime): number {
  const value = masterLevel * runtime.scene.volume / 100 * runtime.track.volume / 100 * runtime.gain;
  return Math.max(0, Math.min(1, value));
}

function applyVolume(runtime: Runtime) {
  if (runtime.destroyed) return;
  const volume = runtimeVolume(runtime);
  const muted = runtime.track.muted || masterShouldMute(master, masterLevel);
  runtime.audio.volume = volume;
  runtime.audio.muted = muted;
}

function rampMaster(next: typeof master) {
  master = next;
  try { localStorage.setItem(MASTER_KEY, JSON.stringify(master)); } catch { /* session only */ }
  if (masterFade) clearInterval(masterFade);
  const from = masterLevel;
  const to = master.muted ? 0 : master.volume / 100;
  const began = performance.now();
  masterFade = window.setInterval(() => {
    const progress = Math.min(1, (performance.now() - began) / 140);
    const eased = 1 - (1 - progress) ** 3;
    masterLevel = from + (to - from) * eased;
    deck.setMaster(masterLevel);
    for (const runtime of liveRuntimes) applyVolume(runtime);
    if (progress >= 1) {
      clearInterval(masterFade);
      masterFade = undefined;
    }
  }, 16);
}

function alignScene(runtime: Runtime, force: boolean) {
  const { audio, track } = runtime;
  if (!runtime.ready || runtime.preview || track.delayMax > 0 || !Number.isFinite(audio.duration) || !audio.duration) return;
  const active = current.active.find(item => item.scene.id === runtime.scene.id);
  const at = active?.pausedAt ?? (current.status === "paused" ? current.pausedAt ?? current.updatedAt : room.now());
  const elapsed = track.heldAt ?? (at - runtime.startedAt);
  const seconds = Math.max(0, (elapsed - (track.skipped ?? 0)) / 1000);
  const target = track.loop ? seconds % audio.duration : Math.min(seconds, audio.duration);
  alignAudio(audio, target, force, track.loop);
}

function shouldPlay(runtime: Runtime): boolean {
  return audioUnlocked && liveRuntimes.has(runtime) && !runtime.retiring && !runtime.paused && (runtime.preview || current.status === "playing");
}

function finishAudition(runtime: Runtime, failed: boolean) {
  if (runtime.destroyed || !runtime.preview || runtime.scene.id !== "audition") return;
  stopPreview();
  void broadcast(LOCAL_CHANNEL,
    { type: "PREVIEW_DONE", id: runtime.track.id, failed }, { destination: "LOCAL" });
}

function syncPlayback(runtime: Runtime) {
  if (runtime.destroyed || !runtime.ready) return;
  const play = shouldPlay(runtime);
  if (runtime.playbackRequested === play) return;
  clearTimeout(runtime.start);
  const delay = runtime.startedAt - room.now();
  if (play && !runtime.preview && delay > 0 && delay < 2000) {
    runtime.start = window.setTimeout(() => syncPlayback(runtime), delay);
    return;
  }
  runtime.playbackRequested = play;
  alignScene(runtime, true);
  if (play) {
    if (!runtime.track.loop && runtime.audio.currentTime >= runtime.audio.duration) return;
    void runtime.audio.play().catch(error => {
      if (!shouldPlay(runtime)) return;
      runtime.playbackRequested = undefined;
      failed(runtime.track.url, runtime.audio, error);
      finishAudition(runtime, true);
    });
  } else {
    runtime.audio.pause();
  }
}

function scheduleRandomRepeat(runtime: Runtime) {
  if (!runtime.track.loop || runtime.track.delayMax <= 0 || runtime.retiring || runtime.destroyed) return;
  const min = Math.max(0, runtime.track.delayMin);
  const max = Math.max(min, runtime.track.delayMax);
  const delay = (min + Math.random() * (max - min)) * 1000;
  runtime.retry = window.setTimeout(() => {
    runtime.retry = undefined;
    if (!shouldPlay(runtime)) return;
    runtime.audio.currentTime = 0;
    void runtime.audio.play().catch(error => failed(runtime.track.url, runtime.audio, error));
  }, delay);
}

function createAudio(scene: Scene, track: Track, startedAt: number, key: string, previewMode: boolean, paused: boolean): Runtime {
  const audio = new Audio(normalizeAudioUrl(track.url));
  audio.preload = "auto";
  audio.loop = track.loop && track.delayMax === 0;
  const runtime: Runtime = {
    key, scene, track, startedAt, preview: previewMode,
    source: trackSource(track), audio, ready: false,
    gain: 1, paused, retiring: false, destroyed: false,
  };
  audio.addEventListener("loadedmetadata", () => {
    if (runtime.destroyed) return;
    runtime.ready = true;
    applyVolume(runtime);
    syncPlayback(runtime);
  });
  audio.addEventListener("waiting", () => { if (shouldPlay(runtime)) loading(); });
  audio.addEventListener("stalled", () => { if (shouldPlay(runtime)) loading(); });
  audio.addEventListener("playing", () => { if (shouldPlay(runtime)) playing(); });
  audio.addEventListener("ended", () => {
    if (!track.loop) finishAudition(runtime, false);
    else scheduleRandomRepeat(runtime);
  });
  audio.addEventListener("error", () => {
    if (runtime.destroyed) return;
    failed(track.url, audio);
    if (previewMode) finishAudition(runtime, true);
  });
  applyVolume(runtime);
  return runtime;
}

function fade(runtime: Runtime, from: number, to: number, duration: number, done?: () => void) {
  if (runtime.fade) clearInterval(runtime.fade);
  if (runtime.settle) clearTimeout(runtime.settle);
  runtime.settle = undefined;
  runtime.gain = from;
  applyVolume(runtime);
  const began = performance.now();
  runtime.fade = window.setInterval(() => {
    const progress = Math.min(1, (performance.now() - began) / Math.max(1, duration));
    runtime.gain = from + (to - from) * progress;
    applyVolume(runtime);
    if (progress >= 1) {
      if (runtime.fade) clearInterval(runtime.fade);
      runtime.fade = undefined;
      runtime.gain = to;
      applyVolume(runtime);
      if (to <= 0) {
        runtime.audio.volume = 0;
        runtime.audio.muted = true;
        runtime.settle = window.setTimeout(() => {
          runtime.settle = undefined;
          done?.();
        }, 80);
      } else done?.();
    }
  }, 40);
}

function destroy(runtime: Runtime) {
  if (runtime.destroyed) return;
  runtime.destroyed = true;
  if (runtime.fade) clearInterval(runtime.fade);
  if (runtime.retry) clearTimeout(runtime.retry);
  if (runtime.settle) clearTimeout(runtime.settle);
  runtime.audio.pause();
  runtime.audio.removeAttribute("src");
  runtime.audio.load();
  clearTimeout(runtime.start);
  liveRuntimes.delete(runtime);
  if (runtimes.get(runtime.key) === runtime) runtimes.delete(runtime.key);
}

function removeRuntime(runtime: Runtime, immediate = false) {
  if (runtimes.get(runtime.key) === runtime) runtimes.delete(runtime.key);
  runtime.retiring = true;
  if (runtime.retry) clearTimeout(runtime.retry);
  runtime.retry = undefined;
  if (immediate || runtime.scene.fadeOut <= 0) destroy(runtime);
  else fade(runtime, runtime.gain, 0, runtime.scene.fadeOut * 1000, () => destroy(runtime));
}

function activateRuntime(runtime: Runtime) {
  for (const retiring of [...liveRuntimes]) {
    if (retiring.key === runtime.key && retiring.retiring) destroy(retiring);
  }
  const replaced = runtimes.get(runtime.key);
  if (replaced && replaced !== runtime) removeRuntime(replaced, true);
  runtimes.set(runtime.key, runtime);
  liveRuntimes.add(runtime);
  applyVolume(runtime);
  if (runtime.scene.fadeIn > 0) fade(runtime, 0, 1, runtime.scene.fadeIn * 1000);
  syncPlayback(runtime);
}

function ensureRuntime(active: ActiveScene, track: Track, previewMode = false) {
  if (sourceKind(track) !== "audio" || !shareable(track.url)) return;
  const key = (previewMode ? "preview" : active.scene.id) + ":" + track.id;
  activateRuntime(createAudio(active.scene, track, active.startedAt, key, previewMode, active.pausedAt !== undefined || track.heldAt !== undefined));
}

function reconcile(state: PlaybackState, immediate = false) {
  const resumingGlobalPause = current.status === "paused" && state.status === "playing";
  current = state;
  const allowed = state.scope === "GLOBAL" || room.controls;
  const desired = new Map<string, { active: ActiveScene; track: Track; source: string }>();
  if (allowed) for (const active of state.active) for (const track of active.scene.tracks) {
    desired.set(`${active.scene.id}:${track.id}`, { active, track, source: trackSource(track) });
  }
  for (const runtime of [...runtimes.values()]) {
    if (!runtime.preview && !desired.has(runtime.key)) removeRuntime(runtime, immediate);
  }
  for (const [key, item] of desired) {
    const runtime = runtimes.get(key);
    const paused = item.active.pausedAt !== undefined || item.track.heldAt !== undefined;
    const resumingScene = !!runtime?.paused && !paused;
    const startedAtChanged = runtime?.startedAt !== item.active.startedAt;
    if (runtime && (runtime.source !== item.source || (startedAtChanged && !resumingScene && !resumingGlobalPause))) {
      removeRuntime(runtime);
      ensureRuntime(item.active, item.track);
    } else if (!runtime) ensureRuntime(item.active, item.track);
    else {
      runtime.scene = item.active.scene;
      runtime.track = item.track;
      runtime.startedAt = item.active.startedAt;
      runtime.paused = paused;
      applyVolume(runtime);
      syncPlayback(runtime);
    }
  }
  for (const runtime of runtimes.values()) if (!runtime.preview) syncPlayback(runtime);
}

function stopPreview() {
  for (const runtime of [...runtimes.values()]) if (runtime.preview) removeRuntime(runtime, true);
}

function previewScene(scene: Scene) {
  stopPreview();
  const active = { scene, startedAt: Date.now() };
  for (const track of scene.tracks) ensureRuntime(active, track, true);
}

function unlock() {
  const silence = new Audio("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=");
  void silence.play().then(() => silence.pause(), () => undefined);
  resetHealth();
  audioUnlocked = true;
  deck.unlock();
  for (const runtime of liveRuntimes) {
    if (runtime.audio.error && !runtime.retiring) {
      runtime.ready = false;
      runtime.playbackRequested = undefined;
      runtime.audio.load();
    }
    syncPlayback(runtime);
  }
}

function publishMix(remoteOnly = false) {
  if (!room.controls) return;
  const local = { type: "STATE", state: current } satisfies SyncMessage;
  const remote = { type: "STATE", state: publicMix(current) } satisfies SyncMessage;
  if (!remoteOnly && validSyncMessage(local)) void broadcast(CHANNEL, local, { destination: "LOCAL" });
  if (validSyncMessage(remote)) void broadcast(CHANNEL, remote, { destination: "REMOTE" });
}

function requestMix() {
  if (room.controls) return publishMix();
  if (room.leader) void room.requests.send("mix", 2000, () =>
    broadcast(CHANNEL, { type: "REQUEST_STATE" }, { destination: "REMOTE" }));
}

function correct(initial = false) {
  for (const runtime of runtimes.values()) {
    if (!runtime.preview && shouldPlay(runtime)) alignScene(runtime, initial);
  }
  deck.correct(initial);
}

function changed(previous?: string, offset = 0) {
  replies.clear();
  stopPreview();
  if (room.controls) {
    // When promoted, keep the last public scene clocks in the new leader's time base.
    const shift = (time: number) => Math.max(0, time - offset);
    const active = current.active.map(item => ({ ...item, startedAt: shift(item.startedAt),
      pausedAt: item.pausedAt === undefined ? undefined : shift(item.pausedAt) }));
    for (const runtime of runtimes.values()) runtime.startedAt = shift(runtime.startedAt);
    reconcile({ ...current, revision: Math.max(current.revision + 1, Date.now()), updatedAt: Date.now(), active,
      pausedAt: current.pausedAt === undefined ? undefined : shift(current.pausedAt) });
  } else {
    reconcile(emptyState(), true);
  }
  deck.handover(previous, offset);
  room.probe();
  requestMix();
  report();
}

let started = false;
OBR.onReady(async () => {
  if (started) return;
  started = true;
  audioUnlocked = false;
  loadMaster();
  await room.start();
  if (room.controls) current.revision = Date.now();
  deck = new Deck(room, masterLevel);
  deck.listen();
  room.changed = changed;
  OBR.broadcast.onMessage(CHANNEL, ({ data, connectionId }) => {
    if (room.clock(data, connectionId, current.revision, (revision, initial) => {
      if (revision > current.revision) requestMix();
      report(room.offset);
      correct(initial && Math.abs(room.offset) >= 1500);
    })) return;
    if (!validSyncMessage(data) || !room.known(connectionId)) return;
    if (data.type === "REQUEST_STATE") {
      if (connectionId === room.self) {
        replies.run("panel", 500, () => {
          report(room.offset);
          if (!room.leader) return;
          deck.panel();
          void broadcast(CHANNEL, { type: "STATE", state: current }, { destination: "LOCAL" });
        });
      } else if (room.controls) {
        replies.run("room", 1500, () => {
          deck.pulse();
          publishMix(true);
        });
      }
      return;
    }
    if (!room.fromLeader(connectionId) || data.state.revision <= current.revision) return;
    if (room.controls && data.type === "MIX") {
      if (!validSyncMessage({ type: "STATE", state: publicMix(data.state) })) return;
      reconcile(data.state);
      publishMix();
    } else if (!room.controls && data.type === "STATE") reconcile(publicMix(data.state));
  });
  OBR.broadcast.onMessage(LOCAL_CHANNEL, ({ data, connectionId }) => {
    if (connectionId !== room.self || !validLocalMessage(data)) return;
    if (data.type === "UNLOCK") unlock();
    if (room.controls && data.type === "PREVIEW") previewScene(data.scene);
    if (data.type === "STOP_PREVIEW") stopPreview();
    if (data.type === "MASTER") {
      if (data.revision === undefined && lastMasterRevision > 0) return;
      if (data.revision !== undefined && data.revision <= lastMasterRevision) return;
      if (data.revision !== undefined) lastMasterRevision = data.revision;
      rampMaster({ volume: data.volume, muted: data.muted });
    }
  });
  const reconnect = async () => {
    await room.refresh();
    room.probe();
    requestMix();
    report();
  };
  window.addEventListener?.("online", () => replies.run("online", 3000, () => void reconnect().catch(() => loading())));
  window.setInterval(() => {
    if (room.controls) deck.pulse();
    else room.probe();
    correct();
    void room.refresh().catch(() => loading());
  }, 10000);
  room.probe();
  if (room.controls) { publishMix(); deck.pulse(); }
  else {
    requestMix();

  }
});
