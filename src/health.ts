import { broadcast } from "./room";
import { LOCAL_CHANNEL, syncMessageSize, uploadedSource } from "./model";

export const issues = ["blocked", "session", "missing", "codec", "network", "loading", "source"] as const;
export type Issue = typeof issues[number];

export function isHealth(value: unknown): value is { type: "HEALTH"; issue?: Issue; enabled: boolean; offset?: number } {
  if (!value || typeof value !== "object" || syncMessageSize(value) > 256) return false;
  const data = value as Record<string, unknown>;
  return data.type === "HEALTH" && typeof data.enabled === "boolean"
    && (data.offset === undefined || (typeof data.offset === "number" && Number.isFinite(data.offset)))
    && (data.issue === undefined || issues.includes(data.issue as Issue));
}

export async function mediaIssue(url: string, code?: number, error?: unknown): Promise<Issue> {
  if ((error as { name?: string })?.name === "NotAllowedError") return "blocked";
  if (uploadedSource(url)) {
    try {
      const response = await fetch(url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(5000) });
      if ([401, 403].includes(response.status)) return "session";
      if (response.status === 404) return "missing";
      if (!response.ok) return "network";
    } catch { return "network"; }
  }
  if (code === 2) return "network";
  if (code === 3 || code === 4) return "codec";
  return "source";
}

// No source URLs, filenames, exception text or session details leave this frame.
let issue: Issue | undefined;
let enabled = false;
let generation = 0;
export function report(offset?: number) {
  void broadcast(LOCAL_CHANNEL, { type: "HEALTH", issue, enabled, offset }, { destination: "LOCAL" });
}
export function resetHealth() {
  generation++;
  issue = undefined;
  enabled = true;
  report();
}
export function loading() {
  if (!issue) { issue = "loading"; report(); }
}
export function playing() {
  if (issue === "loading") { issue = undefined; report(); }
}
export function failed(url: string, audio: HTMLAudioElement, error?: unknown) {
  const token = generation;
  void mediaIssue(url, audio.error?.code, error).then(result => {
    if (token !== generation) return;
    issue = result;
    if (issue === "blocked") enabled = false;
    report();
  });
}
