import { Pace, Requests } from "./pace";
import OBR from "@owlbear-rodeo/sdk";
import { CHANNEL, syncMessageSize } from "./model";

// Broadcast may reject during a disconnect. Never queue commands or effects for replay.
export async function broadcast(channel: string, data: unknown, options: { destination: "LOCAL" | "REMOTE" | "ALL" }) {
  try {
    await OBR.broadcast.sendMessage(channel, data, options);
    return true;
  } catch { return false; }
}

export type Member = { id: string; connectionId: string; role: "GM" | "PLAYER" };

// Use the same total ordering on every peer, independent of roster order and locale.
export function elect(members: Member[]) {
  return members.filter(p => p.role === "GM" && p.connectionId)
    .sort((a, b) => a.id === b.id ? (a.connectionId < b.connectionId ? -1 : 1) : a.id < b.id ? -1 : 1)[0]?.connectionId;
}

export class Room {
  private local!: Member;
  private peers: Member[] = [];
  private version = 0;
  private pending?: { id: string; sent: number };
  private sampled = false;
  private replies = new Map<string, { id: string; at: number }>();
  private clocks = new Pace();
  private lastProbe = new Map<string, string>();
  requests = new Requests();
  offset = 0;
  leader?: string;
  changed = (_previous?: string, _offset?: number) => {};
  get self() { return this.local.connectionId; }
  get gm() { return this.local.role === "GM"; }
  get controls() { return !!this.leader && this.leader === this.self && this.gm; }
  now = () => Date.now() + this.offset;
  known(id: string) { return !!id && (id === this.self || this.peers.some(p => p.connectionId === id)); }
  fromLeader(id: string) { return !!id && id === this.leader; }

  async start(waiting?: () => void) {
    for (;;) {
      try { await this.refresh(); break; }
      catch {
        waiting?.();
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
    OBR.player.onChange(player => this.update(player, this.peers));
    OBR.party.onChange(players => this.update(this.local, players));
  }

  async refresh() {
    const version = ++this.version;
    const [id, connectionId, role, peers] = await Promise.all([
      OBR.player.getId(), OBR.player.getConnectionId(), OBR.player.getRole(), OBR.party.getPlayers(),
    ]);
    if (version === this.version) this.update({ id, connectionId, role }, peers);
  }

  private update(local: Member, peers: Member[]) {
    this.version++;
    const previous = this.leader;
    const changed = !this.local || this.self !== local.connectionId || this.local.role !== local.role;
    this.local = local;
    this.peers = peers.filter(p => p.connectionId !== this.self);
    for (const id of this.lastProbe.keys()) if (!this.known(id)) this.lastProbe.delete(id);
    this.leader = elect([local, ...this.peers]);
    if (!changed && previous === this.leader) return;
    const offset = this.offset;
    this.offset = 0;
    this.pending = undefined;
    this.sampled = false;
    this.clocks.clear();
    this.replies.clear();
    this.lastProbe.clear();
    this.requests = new Requests();
    this.changed(previous, offset);
  }

  probe() {
    if (!this.leader || this.controls) return;
    void this.requests.send("probe", 4000, () => {
      this.pending = { id: crypto.randomUUID(), sent: Date.now() };
      return broadcast(CHANNEL, { type: "PROBE", id: this.pending.id }, { destination: "REMOTE" });
    });
  }

  // A response is useful only to the peer that generated the one-time probe.
  clock(data: unknown, sender: string, revision: number | null, onSample: (revision: number, initial: boolean) => void) {
    if (!data || typeof data !== "object" || !("type" in data) || (data.type !== "PROBE" && data.type !== "CLOCK")) return false;
    if (!this.known(sender)) return true;
    if (data.type === "PROBE") {
      if (!this.controls || revision === null || syncMessageSize(data) > 256 || !("id" in data)
        || typeof data.id !== "string" || !/^[\w-]{1,64}$/.test(data.id) || this.replies.size >= 64) return true;
      if (this.lastProbe.get(sender) === data.id) return true;
      this.lastProbe.set(sender, data.id);
      this.replies.set(sender, { id: data.id, at: Date.now() });
      this.clocks.run("reply", 500, () => {
        const time = Date.now();
        const replies = [...this.replies.values()].map(({ id, at }) => ({ id, wait: time - at }));
        this.replies.clear();
        void this.requests.send("clock", 0, () => broadcast(CHANNEL, { type: "CLOCK", replies, time, revision }, { destination: "REMOTE" }));
      });
      return true;
    }
    if (!this.pending || !this.fromLeader(sender) || syncMessageSize(data) > 8192) return true;
    const reply = "replies" in data && Array.isArray(data.replies)
      ? data.replies.find(entry => entry?.id === this.pending?.id)
      : "id" in data && data.id === this.pending.id ? { wait: 0 } : null;
    if (reply && Number.isSafeInteger(reply.wait) && reply.wait >= 0 && reply.wait <= 3000
      && "time" in data && typeof data.time === "number" && Number.isSafeInteger(data.time)
      && "revision" in data && typeof data.revision === "number" && Number.isSafeInteger(data.revision)) {
      const received = Date.now();
      const rtt = received - this.pending.sent - reply.wait;
      this.pending = undefined;
      if (rtt >= 0 && rtt <= 3000) {
        const sample = data.time - received + rtt / 2;
        this.offset = this.sampled && Math.abs(sample - this.offset) < 1500 ? this.offset * 0.8 + sample * 0.2 : sample;
        const initial = !this.sampled;
        this.sampled = true;
        onSample(data.revision, initial);
      }
    }
    return true;
  }
}

// Avoid seeking on every snapshot. Explicit controls and the initial join take precedence.
export function alignAudio(audio: HTMLAudioElement, target: number, force: boolean, loop = false) {
  if (!Number.isFinite(target) || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  if (!audio.seekable.length && !force) return;
  const delta = Math.abs(audio.currentTime - target);
  const error = loop ? Math.min(delta, Math.abs(audio.duration - delta)) : delta;
  if (error < (force ? 0.05 : 1.5)) return;
  if (!force && Date.now() - (lastSeek.get(audio) ?? -Infinity) < 8000) return;
  try {
    audio.currentTime = Math.max(0, Math.min(audio.duration, target));
    lastSeek.set(audio, Date.now());
  } catch { /* Not all sources support seeking. */ }
}
const lastSeek = new WeakMap<HTMLAudioElement, number>();
