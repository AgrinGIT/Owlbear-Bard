import OBR from "@owlbear-rodeo/sdk";
import { LOCAL_CHANNEL, normalizeAudioUrl, Playlist, Song, uploadedSource, validLocalMessage } from "./model";
import { Command, Event, listenMusic, NowPlaying, orderFor, position, sendMusic } from "./queue";

interface Voice {
  audio: HTMLAudioElement;
  song: Song;
  gain: number;
  frame?: number;
}

export class Deck {
  private list?: Playlist;
  private order: number[] = [];
  private now: NowPlaying | null = null;
  private revision = 0;
  private voice?: Voice;
  private effects = new Set<Voice>();
  private fading = new Set<Voice>();
  private unlocked = false;

  constructor(private gm: boolean, private master: number) {}

  listen(self: string) {
    return listenMusic(self, this.gm, event => {
      if (this.gm) return;
      if (event.type === "NOW") {
        if (event.revision <= this.revision) return;
        this.revision = event.revision;
        const old = this.now;
        this.now = event.current;
        if (!this.now || old?.instance !== this.now.instance) this.replace();
        else if (this.voice) {
          this.voice.song = this.now.song;
          this.mix(this.voice);
          if (old.time !== this.now.time || old.offset !== this.now.offset || old.paused !== this.now.paused || old.failed !== this.now.failed) this.align();
        }
      } else this.effect(event);
    }, command => this.control(command));
  }

  setMaster(level: number) {
    this.master = level;
    if (this.voice) this.mix(this.voice);
    for (const v of this.effects) this.mix(v);
    for (const v of this.fading) this.mix(v);
  }

  unlock() {
    this.unlocked = true;
    if (this.voice?.audio.error || this.now?.failed) {
      if (this.now && this.gm) this.now.failed = false;
      this.replace();
    } else this.align();
  }

  // The saved playlist can change while the background still owns the original queue.
  private protectFiles() {
    const urls = new Set(this.list?.tracks.map(track => track.url).filter(uploadedSource));
    const message = { type: "QUEUE_FILES", urls: [...urls] };
    if (validLocalMessage(message)) void OBR.broadcast.sendMessage(LOCAL_CHANNEL, message, { destination: "LOCAL" });
  }

  private publish() {
    this.revision = Math.max(this.revision + 1, Date.now());
    void sendMusic({ type: "NOW", revision: this.revision, current: this.now });
  }

  private control(command: Command | { type: "QUERY" }) {
    const now = this.now;
    const list = this.list;
    const audio = this.voice?.audio;
    switch (command.type) {
      case "QUERY":
        this.protectFiles();
        if (now && audio && !audio.paused) this.anchor(audio.currentTime);
        return this.publish();
      case "TRIGGER": case "LEVEL":
        return this.effect({ type: command.type === "TRIGGER" ? "HIT" : "GAIN", song: command.song });
      case "HALT": this.effect({ type: "SILENCE" }); return this.stop();
      case "STOP": return this.stop();
      case "START":
        this.list = structuredClone(command.list);
        this.protectFiles();
        this.order = orderFor(this.list);
        return this.select(0);
    }
    if (!list || !now || !audio) return;
    switch (command.type) {
      case "NEXT": return this.select((now.index + 1) % now.count);
      case "PREVIOUS": return this.select((now.index + now.count - 1) % now.count);
      case "VOLUME":
        now.song.volume = command.value;
        this.mix(this.voice!);
        break;
      case "SHUFFLE": {
        const track = this.order[now.index];
        list.shuffle = now.shuffle = !list.shuffle;
        this.order = orderFor(list, track);
        now.index = this.order.indexOf(track);
        break;
      }
      case "REPEAT":
        list.repeat = now.repeat = now.repeat === "off" ? "all" : now.repeat === "all" ? "one" : "off";
        break;
      case "SEEK":
        if (!now.seekable || command.value > now.duration) return;
        this.anchor(command.value);
        this.align();
        break;
      case "PAUSE": case "RESUME":
        if (now.paused === (command.type === "PAUSE")) return;
        this.anchor(audio.paused ? position(now) : audio.currentTime);
        now.paused = !now.paused;
        this.align();
        break;
    }
    this.publish();
  }

  private anchor(offset: number) {
    if (this.now) Object.assign(this.now, { offset, time: Date.now() });
  }

  private stop() {
    this.list = undefined;
    this.protectFiles();
    this.now = null;
    this.replace();
    this.publish();
  }

  private select(index: number) {
    const list = this.list!;
    this.now = {
      song: list.tracks[this.order[index]], listId: list.id, title: list.name,
      index, count: list.tracks.length, shuffle: list.shuffle, repeat: list.repeat,
      instance: crypto.randomUUID(), time: Date.now(), offset: 0, duration: 0,
      paused: false, failed: false, seekable: false,
    };
    this.replace();
    this.publish();
  }

  private advance() {
    const now = this.now!;
    if (now.repeat === "one") return this.select(now.index);
    if (now.index + 1 < now.count) return this.select(now.index + 1);
    if (now.repeat !== "all") return this.stop();
    this.order = orderFor(this.list!);
    this.select(0);
  }

  private mix(v: Voice) {
    v.audio.volume = this.master * v.song.volume / 100 * v.gain;
  }

  private dispose(v: Voice) {
    if (v.frame !== undefined) clearInterval(v.frame);
    this.effects.delete(v);
    this.fading.delete(v);
    v.audio.pause();
    v.audio.removeAttribute("src");
    v.audio.load();
  }

  private fade(v: Voice, target: 0 | 1) {
    if (v.frame !== undefined) clearInterval(v.frame);
    const start = Date.now();
    const from = v.gain;
    // Background iframes may not receive animation frames.
    v.frame = window.setInterval(() => {
      const fraction = Math.min(1, Math.max(0, Date.now() - start) / 400);
      v.gain = from + (target - from) * fraction;
      this.mix(v);
      if (fraction < 1) return;
      clearInterval(v.frame);
      v.frame = undefined;
      if (!target) this.dispose(v);
    }, 20);
  }

  private replace() {
    const old = this.voice;
    this.voice = undefined;
    if (old) {
      if (old.audio.paused || old.audio.ended) this.dispose(old);
      else { this.fading.add(old); this.fade(old, 0); }
    }
    const now = this.now;
    if (!now) return;
    const audio = new Audio(normalizeAudioUrl(now.song.url));
    const v: Voice = { audio, song: now.song, gain: 0 };
    this.voice = v;
    this.mix(v);
    const metadata = () => {
      if (this.voice !== v || !this.gm) return;
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      const seekable = !!duration && audio.seekable.length > 0;
      if (duration === now.duration && seekable === now.seekable) return;
      Object.assign(now, { duration, seekable });
      this.publish();
    };
    audio.addEventListener("loadedmetadata", () => {
      if (this.voice !== v) return;
      metadata();
      this.align();
    });
    for (const name of ["durationchange", "canplay", "progress"]) audio.addEventListener(name, metadata);
    audio.addEventListener("playing", () => {
      if (this.voice !== v) return;
      this.fade(v, 1);
      if (this.gm) { this.anchor(audio.currentTime); this.publish(); }
    });
    audio.addEventListener("timeupdate", () => {
      if (!this.gm || this.voice !== v || now.paused || audio.paused || audio.duration < 2) return;
      if (audio.duration - audio.currentTime < 0.4 && (now.repeat !== "off" || now.index + 1 < now.count)) this.advance();
    });
    audio.addEventListener("ended", () => {
      if (this.gm && this.voice === v && !now.paused) this.advance();
    });
    audio.addEventListener("error", () => this.fail(v));
  }

  private fail(v: Voice) {
    if (!this.gm || this.voice !== v || this.now?.failed) return;
    this.anchor(v.audio.currentTime);
    this.now!.failed = true;
    this.publish();
  }

  private align() {
    const now = this.now;
    const v = this.voice;
    if (!v || !now || !this.unlocked || !v.audio.readyState) return;
    const audio = v.audio;
    if (now.paused || now.failed) audio.pause();
    const offset = position(now);
    if (Number.isFinite(audio.duration) && Math.abs(audio.currentTime - offset) > 0.05) {
      try { audio.currentTime = Math.min(audio.duration, offset); } catch { /* live stream */ }
    }
    if (!now.paused && !now.failed && audio.paused) {
      void audio.play().catch(error => { if (!this.now?.paused && error?.name !== "AbortError") this.fail(v); });
    }
  }

  private effect(event: Exclude<Event, { type: "NOW" }>) {
    if (this.gm) void sendMusic(event);
    if (event.type === "SILENCE") {
      for (const v of this.effects) this.dispose(v);
    } else if (event.type === "GAIN") {
      for (const v of this.effects) if (v.song.id === event.song.id) {
        v.song.volume = event.song.volume;
        this.mix(v);
      }
    } else if (this.unlocked) {
      if (this.effects.size >= 16) this.dispose(this.effects.values().next().value!);
      const audio = new Audio(normalizeAudioUrl(event.song.url));
      const v = { audio, song: event.song, gain: 1 };
      const done = () => { if (this.effects.has(v)) this.dispose(v); };
      this.effects.add(v);
      this.mix(v);
      audio.addEventListener("ended", done);
      audio.addEventListener("error", done);
      void audio.play().catch(done);
    }
  }
}
