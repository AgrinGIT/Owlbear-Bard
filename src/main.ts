import { icon } from "./icons";
import { linkPicker, showLinks } from "./links";
import { Pace } from "./pace";
const controls = new Pace();
import { broadcast, Room } from "./room";
import { Issue, isHealth } from "./health";
import OBR from "@owlbear-rodeo/sdk";
import { Picker } from "emoji-picker-element";
import emojiDataUrl from "emoji-picker-element-data/en/emojibase/data.json?url";
import ruEmoji from "emoji-picker-element/i18n/ru_RU.js";
import ruData from "emoji-picker-element-data/ru/emojibase/data.json?url";
import "./style.css";
import { bilingual as bi, initLanguage, language, setLanguage, t } from "./i18n";
import { Command, listenMusic, NowPlaying, sendMusic, validMessage } from "./queue";
import { mixerRows, quickEffects, esc, collectionView, editor, transport, wireTransport } from "./panel";
import {
  adjustTrack, CHANNEL, LOCAL_CHANNEL, MASTER_KEY, libraryBackup, LIBRARY_LIMITS, Folder, Playlist, Song, migrateLibrary, LocalMessage, PlaybackState,
  detectSource, uploadedSource, validLibrary,
  Scene, SourceKind, SyncMessage, Track, emptyState, normalizeAudioUrl, starterLibrary, validLocalMessage, validScene, validSourceUrl, validSyncMessage, publicMix, shareable, sourceKind,
} from "./model";
import { parseImportedLibrary } from "./importer";
import { loadLibrary, saveLibrary } from "./storage";
import { openMusic } from "./music";

initLanguage();
const room = new Room();
let lastSnapshot = 0;
let issue: Issue | undefined;
const issueLabels: Record<Issue, string> = {
  blocked: "Playback blocked. Click Enable audio.",
  session: "Session expired. Reconnect in Library, then enable audio.",
  missing: "File missing. Restore it in Library.",
  codec: "Unsupported codec or unreadable audio. Check the file.",
  network: "Audio network error. Reconnect and enable audio.",
  loading: "Buffering audio…",
  source: "Audio unavailable. Check the source and enable audio.",
};
const youtubeHint = () => t("YouTube requires a visible player. Replace this track with an audio file.");
let audition: { id: string; done: (failed: boolean) => void } | undefined;

type Section = "Music" | "Scenes" | "Playlists" | "Effects" | "Settings";
let section: Section = "Scenes";
let now: NowPlaying | null = null;
let revision = 0;
let queuedFiles = new Set<string>();

const isPreview = new URLSearchParams(location.search).has("preview");
const app = document.querySelector<HTMLDivElement>("#app")!;
let role: "GM" | "PLAYER" = "PLAYER";
let library = migrateLibrary(starterLibrary(t("My scenes")));
let playback = emptyState();
let selectedFolder = "";
let master = { volume: 80, muted: false };
let audioEnabled = false;
let previewSceneId: string | null = null;
let foldersCollapsed = false;

let masterRevision = Date.now() * 1000;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

try {
  const stored = JSON.parse(localStorage.getItem(MASTER_KEY) || "null") as typeof master | null;
  if (stored && typeof stored.volume === "number" && stored.volume >= 0 && stored.volume <= 100 && typeof stored.muted === "boolean") master = stored;
} catch { /* ignored */ }


const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const pauseIcon = `<svg class="pause-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="3" width="4.5" height="14" rx="1.4"></rect><rect x="11.5" y="3" width="4.5" height="14" rx="1.4"></rect></svg>`;
const plusIcon = `<svg class="button-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"></path></svg>`;
const importIcon = `<svg class="button-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 11V2m0 0L4.5 5.5M8 2l3.5 3.5M3 9.5V14h10V9.5"></path></svg>`;
const exportIcon = `<svg class="button-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v9m0 0 3.5-3.5M8 11 4.5 7.5M3 6.5V2h10v4.5"></path></svg>`;
const chevronIcon = (collapsed: boolean) => `<svg class="button-icon chevron-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${collapsed ? "M6 3.5 10.5 8 6 12.5" : "M10 3.5 5.5 8l4.5 4.5"}"></path></svg>`;
function emojiField(id: string, value: string, label: string) {
  return `<label class="emoji-field">${label}<div class="emoji-control"><input id="${id}" maxlength="12" value="${esc(value)}" placeholder="♫"><details class="emoji-picker"><summary title="${t("Choose an emoji")}" aria-label="${t("Choose an emoji")}">☺</summary><div class="emoji-panel" data-emoji-panel="${id}"></div></details></div></label>`;
}

function wireEmojiPickers(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-emoji-panel]").forEach(panel => {
    const input = byId<HTMLInputElement>(panel.dataset.emojiPanel!);
    const picker = new Picker(language === "ru" ? { dataSource: ruData, locale: "ru", i18n: ruEmoji } : { dataSource: emojiDataUrl, locale: "en" });
    picker.className = "bard-emoji-picker dark";
    picker.addEventListener("emoji-click", event => {
      if (!event.detail.unicode) return;
      input.value = event.detail.unicode;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      panel.closest("details")?.removeAttribute("open");
      input.focus();
    });
    panel.append(picker);
    requestAnimationFrame(() => {
      const root = picker.shadowRoot;
      if (!root) return;
      const style = document.createElement("style");
      style.textContent = `
        .nav { gap: 3px; padding: 0 7px 7px; overflow: visible; }
        .nav-button { min-width: 0; height: 31px; border-radius: 8px; transition: background .15s ease, color .15s ease; }
        .nav-button[aria-selected="true"] { background: #493b62; box-shadow: inset 0 0 0 1px #745aa0; }
        .nav-emoji { width: 100%; height: 31px; font-size: 17px; }
        .indicator-wrapper { display: none; }
        .favorites { padding: 4px 3px; background: #1d1925; }
        .emoji.active, button.emoji.active { border-radius: 9px; background: #3b314d; }
      `;
      root.append(style);
    });
  });
}

function toast(message: string, error = false) {
  const node = document.createElement("div");
  node.className = `toast${error ? " error" : ""}`;
  node.textContent = message;
  (Array.from(document.querySelectorAll("dialog[open]")).at(-1) ?? document.body).append(node);
  setTimeout(() => node.remove(), 2600);
}

async function persist() {
  if (!isPreview) {
    try { await saveLibrary(library); }
    catch { toast(t("Storage unavailable. Export your changes before closing the panel."), true); }
  }
  render();
}

async function publish(next: PlaybackState, levelOnly = false) {
  if (role !== "GM") return;
  const active = next.active.map(item => ({ ...item, scene: { ...item.scene,
    tracks: item.scene.tracks.filter(track => sourceKind(track) === "audio" && shareable(track.url)),
  } }));
  if (active.some((item, i) => item.scene.tracks.length !== next.active[i].scene.tracks.length)) {
    const excluded = next.active.flatMap(item => item.scene.tracks);
    toast(excluded.some(track => sourceKind(track) === "youtube" || detectSource(track.url) === "YouTube")
      ? youtubeHint() : excluded.some(track => detectSource(track.url) === "Suno") ? sunoMessage()
      : t("Use a public HTTPS audio URL without private parameters."), true);
    if (active.every(item => !item.scene.tracks.length) && !playback.active.length) return;
  }
  if (isPreview) return toast(t("Playback requires an Owlbear Rodeo room."));
  const state = { ...next, active: active.filter(item => item.scene.tracks.length), version: 1 as const,
    revision: Math.max(playback.revision + 1, Date.now()), updatedAt: Date.now() };
  const message = { type: "MIX", state } satisfies SyncMessage;
  if (!validSyncMessage({ type: "STATE", state }) || !validSyncMessage({ type: "STATE", state: publicMix(state) })) {
    toast(t("This active mix is too large to synchronize. Stop a scene or shorten its source URLs."), true);
    return;
  }
  const previous = playback;
  playback = state;
  const send = async () => {
    if (playback !== state || role !== "GM") return;
    if (!await broadcast(CHANNEL, message, { destination: "LOCAL" }) && playback === state) {
      playback = previous;
      render();
      commandFailed();
      requestState();
    }
  };
  if (levelOnly) controls.run("mix", 180, () => void send());
  else { render(); await send(); }
}

function commandFailed() {
  lastSnapshot = 0;
  refreshStatus();
  toast(t("Command not sent. Check your connection and try again."), true);
}

async function sendLocal(message: LocalMessage) {
  if (isPreview) return;
  if (!validLocalMessage(message)) {
    toast(t("This scene is too large to preview. Shorten its source URLs or remove a track."), true);
    return;
  }
  if (!await broadcast(LOCAL_CHANNEL, message, { destination: "LOCAL" })) {
    if (message.type === "UNLOCK") audioEnabled = false;
    commandFailed();
  }
}

function isActive(sceneId: string) { return playback.active.some(item => item.scene.id === sceneId); }

async function toggleScene(scene: Scene) {
  if (isActive(scene.id)) {
    await publish({ ...playback, active: playback.active.filter(item => item.scene.id !== scene.id) });
  } else {
    await publish({ ...playback, status: "playing", pausedAt: undefined, active: [...playback.active, { scene, startedAt: Date.now() + 250 }] });
  }
}

async function togglePause() {
  if (playback.status === "playing") {
    await publish({ ...playback, status: "paused", pausedAt: Date.now() });
  } else {
    const pausedFor = playback.pausedAt ? Date.now() - playback.pausedAt : 0;
    await publish({
      ...playback,
      status: "playing",
      pausedAt: undefined,
      active: playback.active.map(item => item.pausedAt ? item : { ...item, startedAt: item.startedAt + pausedFor }),
    });
  }
}

async function toggleScenePause(sceneId: string) {
  if (playback.status === "paused") return;
  const active = playback.active.find(item => item.scene.id === sceneId);
  if (!active) return;
  const now = Date.now();
  await publish({
    ...playback,
    active: playback.active.map(item => {
      if (item.scene.id !== sceneId) return item;
      if (!item.pausedAt) return { ...item, pausedAt: now };
      return { ...item, startedAt: item.startedAt + (now - item.pausedAt), pausedAt: undefined };
    }),
  });
}

function updateMasterControls() {
  const silent = master.muted || master.volume === 0;
  const mute = document.getElementById("mute") as HTMLButtonElement | null;
  if (mute) {
    mute.innerHTML = icon(silent ? "mute" : "sound");
    mute.title = master.muted ? t("Unmute master volume") : t("Mute master volume");
  }
  const input = document.getElementById("master-volume") as HTMLInputElement | null;
  if (input) {
    input.value = String(master.volume);
    input.style.setProperty("--range-value", `${master.volume}%`);
  }
  const label = document.querySelector<HTMLElement>(".volume-value");
  if (label) label.textContent = `${master.volume}%`;
}

function queueMasterSync() {
  controls.run("master", 80, () => {
    const revision = ++masterRevision;
    void sendLocal({ type: "MASTER", ...master, revision });
  });
}

function setMaster(volume: number, muted = master.muted) {
  master = { volume: Math.max(0, Math.min(100, volume)), muted };
  if (!isPreview) {
    try { localStorage.setItem(MASTER_KEY, JSON.stringify(master)); } catch { /* Session only. */ }
  }
  updateMasterControls();
  if (!isPreview) queueMasterSync();
}

async function enableAudio() {
  if (isPreview) return toast(t("Audio requires an Owlbear Rodeo room."));
  audioEnabled = true;
  issue = undefined;
  await sendLocal({ type: "UNLOCK" });
  render();
  refreshStatus();
}

type RenderViewState = {
  windowX: number;
  windowY: number;
  scenesTop: number;
  foldersTop: number;
};

function captureRenderView(): RenderViewState {
  return {
    windowX: window.scrollX,
    windowY: window.scrollY,
    scenesTop: document.querySelector<HTMLElement>(".scenes")?.scrollTop || 0,
    foldersTop: document.querySelector<HTMLElement>(".folder-list")?.scrollTop || 0,
  };
}

function restoreRenderView(view: RenderViewState) {
  const scenes = document.querySelector<HTMLElement>(".scenes");
  if (scenes) scenes.scrollTop = view.scenesTop;
  const folders = document.querySelector<HTMLElement>(".folder-list");
  if (folders) folders.scrollTop = view.foldersTop;
  window.scrollTo(view.windowX, view.windowY);
}

function render() {
  const view = captureRenderView();
  if (!selectedFolder || !library.folders.some(folder => folder.id === selectedFolder)) selectedFolder = library.folders[0]?.id || "";
  const currentFolder = library.folders.find(folder => folder.id === selectedFolder);
  const scenes = library.scenes.filter(scene => scene.folderId === selectedFolder);
  const isGm = role === "GM";
  const home = section === "Scenes";
  const silent = master.muted || master.volume === 0;
  app.innerHTML = `
    <div class="shell ${home ? "home" : "subpage"}">
      <header class="topbar">
        <div class="brand">${icon("wave")}<strong>Owlbear Bard</strong></div>
        <span id="connection" role="status">${statusText()}</span>
        <button id="locale" title="${t("Language")}">${language.toUpperCase()}</button>
        <button id="settings" title="${t("Settings")}" aria-pressed="${section === "Settings"}">${icon("gear")}</button>
      </header>
      ${issue ? `<div role="status" class="health">${t(issueLabels[issue])}</div>` : ""}
      <nav class="tabs">
        ${(isGm ? ["Scenes","Music","Playlists","Effects"] : ["Scenes","Library"]).map(key =>
          `<button data-tab="${key}" aria-pressed="${key === section}">${t(key === "Scenes" && !isGm ? "Playback" : key)}</button>`).join("")}
      </nav>
      ${now ? transport(now, isGm) : home && isGm ? `<section class="deck idle">
        ${icon("disc")}<div><strong>${playback.active.length ? esc(playback.active[0].scene.name) : t("Nothing playing")}</strong>
        <small>${playback.active.length ? t("Scenes") + " · " + playback.active.length : t("Start a scene or pick music")}</small></div>
        <button class="secondary" data-tab="Music">${icon("note")} ${t("Music")}</button></section>` : ""}
      ${home ? mixerRows(now, playback, isGm) : ""}
      <section class="mixerbar">
        <div class="master-volume"><button class="mute" id="mute" title="${master.muted ? t("Unmute master volume") : t("Mute master volume")}">${icon(silent ? "mute" : "sound")}</button><input id="master-volume" aria-label="${t("Master volume")}" type="range" min="0" max="100" value="${master.volume}" style="--range-value:${master.volume}%"><span class="volume-value">${master.volume}%</span></div>
        ${isGm ? `<div class="scope" title="${t("Scene audience")}"><button data-scope="GLOBAL" class="${playback.scope === "GLOBAL" ? "active" : ""}">${t("Everyone")}</button><button data-scope="LOCAL" class="${playback.scope === "LOCAL" ? "active" : ""}">${t("Only me")}</button></div>` : ""}
        <button class="unlock ${audioEnabled ? "ok" : ""}" id="unlock">${audioEnabled ? t("Audio on") : t("Enable audio")}</button>
        ${isGm ? `<button class="icon-btn" id="pause" title="${t("Pause / resume all")}" ${playback.active.length || now ? "" : "disabled"}>${icon(globallyPaused() ? "play" : "pause")}</button><button class="icon-btn danger" id="stop-all" title="${t("Stop all")}">${icon("stop")}</button>` : ""}
      </section>
      ${home && isGm ? quickEffects(library.effects) : ""}
      ${section === "Settings" ? settings() : section === "Music" ? '<main class="collection saved"></main>' : section !== "Scenes" ? collectionView(library, section, now) : isGm ? `
      <main class="workspace ${foldersCollapsed ? "folders-collapsed" : ""}">
        <aside class="folders">
          <div class="section-title"><button id="toggle-folders" class="folders-toggle" title="${foldersCollapsed ? t("Expand folders") : t("Collapse folders")}">${chevronIcon(foldersCollapsed)}</button><span>${t("Folders")}</span><button id="add-folder" title="${t("New folder")}">${plusIcon}</button></div>
          <div class="folder-list">${library.folders.map(folder => `<button class="folder ${folder.id === selectedFolder ? "active" : ""}" data-folder="${folder.id}" title="${esc(folder.name)}"><span class="folder-symbol ${folder.icon ? "has-emoji" : ""}">${folder.icon ? `<b>${esc(folder.icon)}</b>` : ""}<i style="background:${esc(folder.color)}"></i></span><span>${esc(folder.name)}</span><em>${library.scenes.filter(s => s.folderId === folder.id).length}</em></button>`).join("")}</div>
        </aside>
        <section class="scenes">
          <div class="scene-heading"><div><span>${t("Scenes")}</span><h2>${esc(currentFolder?.name || t("No folder"))}</h2></div><div class="heading-actions"><button id="edit-folder" class="secondary" ${currentFolder ? "" : "disabled"}>${t("Folder settings")}</button><button id="add-scene" class="primary" ${currentFolder ? "" : "disabled"}>${plusIcon}<span>${t("New scene")}</span></button></div></div>
          <div class="scene-grid">
            ${scenes.length ? scenes.map(sceneCard).join("") : `<div class="blank"><div>♫</div><strong>${t("No sound scenes here yet")}</strong><span>${t("Create a scene and add music, rain, voices, or any other sounds.")}</span><button id="blank-add" class="primary">${plusIcon}<span>${t("Create the first scene")}</span></button></div>`}
          </div>
        </section>
      </main>` : playerView()}
    </div>`;

  wireCommon();
  wireTransport(now, command, room.now);
  if (section === "Settings") {
    if (isGm) wireBackups();
    byId<HTMLSelectElement>("language").onchange = e => {
      setLanguage((e.target as HTMLSelectElement).value === "ru" ? "ru" : "en");
      render();
    };
  } else if (section === "Music" && isGm) {
    showLinks(app.querySelector(".saved")!, library.links, {
      files: () => musicLibrary(t("New scene"), track => openSceneDialog(undefined, track)),
      pick: (url, name) => openSceneDialog(undefined, { ...newTrack(), url, name, kind: "audio" }),
      manage: {
        preview: isPreview, play: playOne,
        update(links) {
          const next = { ...library, links };
          if (!validLibrary(next)) return toast(t("Link limit reached."), true);
          library = next;
          void persist();
        },
      },
    });
  } else if (isGm && section !== "Scenes") wireCollection();
  if (isGm) wireGm();
  restoreRenderView(view);
}

function playerView() {
  const uploaded = (now && uploadedSource(now.song.url)) || playback.active.some(item => item.scene.tracks.some(track => uploadedSource(track.url)));
  const help = !now && playback.scope === "LOCAL" ? t("Only game masters can hear this mix.")
    : uploaded ? t("For uploaded tracks, connect with your listener code in Library, then enable audio.")
    : t("This volume control affects only your browser.");
  return `<main class="player-view"><div class="player-orb ${now ? now.paused ? "paused" : "playing" : playback.status}"><span>♫</span></div><h2>${now ? esc(now.song.name) : playback.active.length ? t("Scenes") + " · " + playback.active.length : t("Waiting for audio")}</h2><p>${help}</p></main>`;
}

function sceneCard(scene: Scene) {
  const activeScene = playback.active.find(item => item.scene.id === scene.id);
  const active = !!activeScene;
  const paused = activeScene?.pausedAt !== undefined;
  return `<article class="scene-card ${active ? "active" : ""}" style="--accent:${esc(scene.color)}">
    <button class="play-scene" data-play="${scene.id}"><span class="scene-icon">${esc(scene.icon || "♫")}</span><span class="play-mark">${active ? "■" : "▶"}</span></button>
    <div class="scene-info"><strong>${esc(scene.name)}</strong><span>${t("Tracks")} · ${scene.tracks.length}</span></div>
    <div class="scene-actions">${active ? `<button data-scene-pause="${scene.id}" title="${paused ? t("Resume from saved position") : t("Pause scene")}" ${playback.status === "paused" ? "disabled" : ""}>${paused ? "▶" : pauseIcon}</button>` : ""}<button class="edit-scene" data-edit="${scene.id}" title="${t("Edit")}">✎</button><button data-delete="${scene.id}" title="${t("Delete")}">×</button></div>
    <label class="scene-volume" title="${t("Scene volume")}"><span>🔉</span><input data-scene-volume="${scene.id}" aria-label="${t("Volume")} · ${esc(scene.name)}" type="range" min="0" max="100" value="${scene.volume}" style="--range-value:${scene.volume}%"><em data-scene-volume-value="${scene.id}">${scene.volume}%</em></label>
  </article>`;
}

function globallyPaused() {
  return playback.active.length ? playback.status === "paused" : now?.paused;
}

function settings() {
  return `<main class="collection"><h2>${t("Settings")}</h2>
    <label>${t("Language")} <select id="language"><option value="en" ${language === "en" ? "selected" : ""}>English</option>
      <option value="ru" ${language === "ru" ? "selected" : ""}>Русский</option></select></label>
    <p>${t("Playlists and effects play for everyone over the scenes.")}</p>
    ${role === "GM" ? `<h2>${t("Library backup")}</h2><div class="library-actions"><button id="import" title="${t("Import an Owlbear Bard, Ambient Forge, JSON or Djinni library")}">${importIcon}<span>${t("Import")}</span></button><button id="export">${exportIcon}<span>${t("Export")}</span></button><button id="delete-all-scenes" class="delete-all-scenes">${t("Delete all folders &amp; scenes")}</button><input id="import-file" type="file" accept=".obard,.aforge,.json,.djinni,.txt,application/json,text/plain" hidden></div>` : ""}</main>`;
}

function command(message: Command) {
  if (role !== "GM") return;
  if (isPreview) return toast(t("Playback requires an Owlbear Rodeo room."));
  if ((message.type === "START" && message.list.tracks.some(track => !shareable(track.url)))
    || ("song" in message && !shareable(message.song.url))) return toast(t("Use a public HTTPS audio URL without private parameters."), true);
  if (!validMessage(message)) return toast(t("Playlist exceeds the 15 KiB message limit."), true);
  if (!audioEnabled && (message.type === "START" || message.type === "TRIGGER")) void enableAudio();
  const send = () => { void sendMusic(message, "LOCAL")?.then(sent => { if (!sent) commandFailed(); }); };
  if (message.type === "VOLUME" || message.type === "SEEK") {
    const instance = now?.instance;
    controls.run(message.type, 180, () => { if (instance && now?.instance === instance) send(); });
  } else if (message.type === "LEVEL") controls.run("level:" + message.song.id, 180, send);
  else send();
}

function wireCollection() {
  const effects = section === "Effects";
  const items = effects ? library.effects : library.playlists;
  const edit = (item?: Playlist | Song) => {
    const dialog = dialogShell(t(effects ? item ? "Edit effect" : "New effect" : item ? "Edit playlist" : "New playlist"), "", true);
    editor(dialog, effects, item, {
      pick: (draft, add) => musicLibrary(t("Use track"), add, draft),
      error: message => toast(message, true),
      save: entry => {
        const next = { ...library };
        if ("tracks" in entry) next.playlists = item ? next.playlists.map(p => p.id === entry.id ? entry : p) : [...next.playlists, entry];
        else next.effects = item ? next.effects.map(e => e.id === entry.id ? entry : e) : [...next.effects, entry];
        if (!validLibrary(next)) return toast(t("Check the library size and total track count."), true);
        library = next;
        dialog.close();
        void persist();
      },
    });
  };
  byId("create-item").onclick = () => edit();
  app.querySelectorAll<HTMLElement>("[data-item]").forEach((row, i) => {
    const item = items[i];
    row.querySelector<HTMLButtonElement>(".start")!.onclick = () => {
      if ("tracks" in item) command({ type: "START", list: item });
      else command({ type: "TRIGGER", song: item });
    };
    row.querySelector<HTMLButtonElement>(".edit")!.onclick = () => edit(item);
    row.querySelector<HTMLButtonElement>(".remove")!.onclick = () => {
      if (!confirm(t(effects ? "Delete effect?" : "Delete playlist?"))) return;
      if (!effects && now?.listId === item.id) command({ type: "STOP" });
      items.splice(i, 1);
      void persist();
    };
    if ("tracks" in item) return;
    const volume = row.querySelector("input")!;
    volume.oninput = () => {
      item.volume = Number(volume.value);
      volume.style.setProperty("--range-value", volume.value + "%");
      row.querySelector("output")!.textContent = volume.value + "%";
    };
    volume.onchange = () => {
      if (!isPreview) {
        command({ type: "LEVEL", song: item });
        void saveLibrary(library).catch(() => toast(t("Local storage operation failed."), true));
      }
    };
  });
}

function wireBackups() {
  byId<HTMLButtonElement>("export").onclick = exportLibrary;
  byId<HTMLButtonElement>("delete-all-scenes").onclick = openDeleteAllDialog;
  byId<HTMLButtonElement>("import").onclick = () => {
    const input = byId<HTMLInputElement>("import-file");
    // Selecting the same backup twice does not fire `change` unless the old
    // value is cleared first.
    input.value = "";
    input.click();
  };
  byId<HTMLInputElement>("import-file").onchange = event => void importLibrary((event.target as HTMLInputElement).files?.[0]);
}

function wireCommon() {
  byId("locale").onclick = () => { setLanguage(language === "ru" ? "en" : "ru"); render(); };
  byId("settings").onclick = () => { section = section === "Settings" ? "Scenes" : "Settings"; render(); };
  app.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach(button => button.onclick = () => {
    if (button.dataset.tab === "Library") return musicLibrary(t("New scene"), track => openSceneDialog(undefined, track));
    section = button.dataset.tab as Section;
    render();
  });
  byId<HTMLButtonElement>("unlock").onclick = () => void enableAudio();
  byId<HTMLButtonElement>("mute").onclick = () => setMaster(master.volume, !master.muted);
  byId<HTMLInputElement>("master-volume").oninput = event => {
    const input = event.target as HTMLInputElement;
    setMaster(Number(input.value));
  };
}

function wireGm() {
  byId<HTMLButtonElement>("pause").onclick = () => {
    if (now) command({ type: globallyPaused() ? "RESUME" : "PAUSE" });
    if (playback.active.length) void togglePause();
  };
  byId<HTMLButtonElement>("stop-all").onclick = () => { command({ type: "HALT" }); void publish({ ...playback, active: [], status: "playing", pausedAt: undefined }); };
  document.querySelectorAll<HTMLButtonElement>("[data-scope]").forEach(button => button.onclick = () => void publish({ ...playback, scope: button.dataset.scope as "GLOBAL" | "LOCAL" }));
  if (section !== "Scenes") return;
  app.querySelectorAll<HTMLButtonElement>("[data-quick]").forEach(button => {
    button.onclick = () => command({ type: "TRIGGER", song: library.effects[Number(button.dataset.quick)] });
  });
  app.querySelectorAll<HTMLElement>(".mix-row").forEach(row => {
    const scene = row.dataset.sceneId!, track = row.dataset.trackId!;
    const level = row.querySelector("input")!;
    level.oninput = () => {
      const value = Number(level.value);
      row.querySelector("output")!.textContent = value + "%";
      level.style.setProperty("--range-value", value + "%");
      if (scene) void publish(adjustTrack(playback, scene, track, value), true);
      else command({ type: "VOLUME", value });
    };
    row.querySelector<HTMLButtonElement>(".toggle")!.onclick = () => {
      if (scene) void publish(adjustTrack(playback, scene, track, "pause"));
      else command({ type: now?.paused ? "RESUME" : "PAUSE" });
    };
    row.querySelector<HTMLButtonElement>(".stop")!.onclick = () => {
      if (scene) void publish(adjustTrack(playback, scene, track, "stop"));
      else command({ type: "STOP" });
    };
  });
  byId<HTMLButtonElement>("toggle-folders").onclick = () => { foldersCollapsed = !foldersCollapsed; render(); };
  document.querySelectorAll<HTMLButtonElement>("[data-folder]").forEach(button => button.onclick = () => {
    selectedFolder = button.dataset.folder!;
    foldersCollapsed = true;
    render();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-play]").forEach(button => button.onclick = () => { const scene = library.scenes.find(s => s.id === button.dataset.play); if (scene) void toggleScene(scene); });
  document.querySelectorAll<HTMLButtonElement>("[data-scene-pause]").forEach(button => button.onclick = () => void toggleScenePause(button.dataset.scenePause!));
  document.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach(button => button.onclick = () => { const scene = library.scenes.find(s => s.id === button.dataset.edit); if (scene) openSceneDialog(scene); });
  document.querySelectorAll<HTMLButtonElement>("[data-delete]").forEach(button => button.onclick = () => void deleteScene(button.dataset.delete!));
  document.querySelectorAll<HTMLButtonElement>("[data-preview]").forEach(button => button.onclick = () => {
    const scene = library.scenes.find(s => s.id === button.dataset.preview);
    if (!scene) return;
    if (previewSceneId === scene.id) {
      previewSceneId = null;
      void sendLocal({ type: "STOP_PREVIEW" });
    } else {
      previewSceneId = scene.id;
      void sendLocal({ type: "PREVIEW", scene });
    }
    render();
  });
  document.querySelectorAll<HTMLInputElement>("[data-scene-volume]").forEach(input => {
    input.oninput = () => {
      input.style.setProperty("--range-value", `${input.value}%`);
      const label = document.querySelector<HTMLElement>(`[data-scene-volume-value="${input.dataset.sceneVolume}"]`);
      if (label) label.textContent = `${input.value}%`;
    };
    input.onchange = async () => {
      const sceneId = input.dataset.sceneVolume!;
      const volume = Number(input.value);
      const scene = library.scenes.find(item => item.id === sceneId);
      if (!scene) return;
      const updatedScene = { ...scene, volume };
      library = { ...library, scenes: library.scenes.map(item => item.id === sceneId ? updatedScene : item) };
      if (!isPreview) void saveLibrary(library).catch(() => toast(t("Local storage operation failed."), true));
      if (isActive(sceneId)) {
        await publish({ ...playback, active: playback.active.map(item => item.scene.id === sceneId ? { ...item, scene: { ...item.scene, volume } } : item) }, true);
      } else if (previewSceneId === sceneId) {
        await sendLocal({ type: "PREVIEW", scene: updatedScene });
      }
    };
  });
  byId<HTMLButtonElement>("add-folder").onclick = () => openFolderDialog();
  byId<HTMLButtonElement>("edit-folder").onclick = () => { const folder = library.folders.find(f => f.id === selectedFolder); if (folder) openFolderDialog(folder); };
  byId<HTMLButtonElement>("add-scene").onclick = () => openSceneDialog();
  document.getElementById("blank-add")?.addEventListener("click", () => openSceneDialog());

}

function dialogShell(title: string, body: string, wide = false) {
  document.querySelector("dialog")?.remove();
  const dialog = document.createElement("dialog");
  dialog.className = wide ? "wide" : "";
  dialog.innerHTML = `<form method="dialog"><div class="dialog-head"><h2>${esc(title)}</h2><button value="cancel" class="dialog-x">×</button></div>${body}</form>`;
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
  return dialog;
}

function openFolderDialog(folder?: Folder) {
  if (!folder && library.folders.length >= LIBRARY_LIMITS.folders) {
    toast(bi("Folder limit reached.", "Достигнут лимит папок."), true);
    return;
  }
  const dialog = dialogShell(folder ? t("Folder settings") : t("New folder"), `
    <div class="folder-fields">${emojiField("folder-icon", folder?.icon || "", t("Icon"))}<label>${t("Name")}<input id="folder-name" maxlength="40" value="${esc(folder?.name || t("New folder"))}" required></label><label>${t("Color")}<input id="folder-color" type="color" value="${folder?.color || "#8b6ff7"}"></label></div>
    <div class="dialog-actions">${folder && library.folders.length > 1 ? `<button type="button" id="delete-folder" class="danger-text">${t("Delete folder")}</button>` : "<span></span>"}<button value="cancel" class="secondary">${t("Cancel")}</button><button type="button" id="save-folder" class="primary">${t("Save")}</button></div>`);
  dialog.classList.add("folder-dialog");
  wireEmojiPickers(dialog);
  byId<HTMLButtonElement>("save-folder").onclick = async () => {
    const name = byId<HTMLInputElement>("folder-name").value.trim();
    if (!name) return;
    const next: Folder = { id: folder?.id || crypto.randomUUID(), name, color: byId<HTMLInputElement>("folder-color").value, icon: byId<HTMLInputElement>("folder-icon").value.trim() };
    library = folder ? { ...library, folders: library.folders.map(item => item.id === folder.id ? next : item) } : { ...library, folders: [...library.folders, next] };
    selectedFolder = next.id; dialog.close(); await persist();
  };
  document.getElementById("delete-folder")?.addEventListener("click", async () => {
    if (!folder || !confirm(t("Delete this folder and every scene inside it?"))) return;
    const removedIds = new Set(library.scenes.filter(s => s.folderId === folder.id).map(s => s.id));
    library = { ...library, folders: library.folders.filter(f => f.id !== folder.id), scenes: library.scenes.filter(s => s.folderId !== folder.id) };
    dialog.close(); await persist();
    if ([...removedIds].some(isActive)) await publish({ ...playback, active: playback.active.filter(item => !removedIds.has(item.scene.id)) });
  });
}

function newTrack(): Track {
  return { id: crypto.randomUUID(), name: t("New track"), url: "", kind: "auto", volume: 100, muted: false, loop: true, delayMin: 0, delayMax: 0 };
}

const sunoMessage = () => t("Suno links cannot play here. If you have permission, download the audio in Suno and upload it via Library.");

function musicLibrary(action: string, pick: (track: Track) => void, draft?: { tracks: Song[] }) {
  if (draft && role === "GM" && library.links.some(link => shareable(link.url))) {
    return linkPicker(library.links, {
      files: () => openFiles(action, pick, draft),
      pick: (url, name) => pick({ ...newTrack(), url, name, kind: "audio" }),
    });
  }
  openFiles(action, pick, draft);
}

function playOne(url: string, name: string) {
  command({ type: "START", list: { id: crypto.randomUUID(), name, shuffle: false, repeat: "off",
    tracks: [{ id: crypto.randomUUID(), name, url, volume: 100 }] } });
}

function openFiles(action: string, pick: (track: Track) => void, draft?: { tracks: Song[] }) {
  openMusic({
    action, manager: role === "GM",
    pick: (url, name) => pick({ ...newTrack(), name, url, kind: "audio" }),
    inUse: url => queuedFiles.has(url) || now?.song.url === url || library.effects.some(song => song.url === url) || [...library.playlists, ...library.scenes, ...playback.active.map(item => item.scene), ...(draft ? [draft] : [])]
      .some(scene => scene.tracks.some(track => track.url === url)),
    stopPreview: () => {
      audition = undefined;
      void sendLocal({ type: "STOP_PREVIEW" });
    },
    preview: (url, name, done) => {
      if (isPreview) { toast(t("Playback requires an Owlbear Rodeo room.")); return false; }
      const track = { ...newTrack(), url, name, kind: "audio" as const, loop: false };
      audition = { id: track.id, done };
      if (!audioEnabled) void enableAudio();
      void sendLocal({ type: "PREVIEW", scene: {
        id: "audition", name, icon: "", color: "#9b7cff", folderId: selectedFolder, volume: 100,
        fadeIn: 0, fadeOut: 0, tracks: [track],
      } });
      return true;
    },
    play: playOne,
    authorized: () => { if (audioEnabled) void sendLocal({ type: "UNLOCK" }); },
  });
}

function openSceneDialog(existing?: Scene, initial?: Track) {
  if (!existing && library.scenes.length >= LIBRARY_LIMITS.scenes) {
    toast(bi("Scene limit reached.", "Достигнут лимит сцен."), true);
    return;
  }
  let draft: Scene = existing ? structuredClone(existing) : {
    id: crypto.randomUUID(), folderId: selectedFolder, name: t("New scene"), icon: "♫", color: library.folders.find(f => f.id === selectedFolder)?.color || "#8b6ff7", volume: 80, fadeIn: 0, fadeOut: 3, tracks: [newTrack()],
  };
  if (initial) { draft.name = initial.name.slice(0, 50); draft.tracks = [initial]; }
  for (const track of draft.tracks) track.url = normalizeAudioUrl(track.url);
  const dialog = dialogShell(existing ? t("Edit scene") : t("New sound scene"), `<div id="scene-editor"></div>`, true);
  const draw = () => {
    byId<HTMLDivElement>("scene-editor").innerHTML = `
      <div class="scene-fields">${emojiField("scene-icon", draft.icon, t("Icon"))}<label>${t("Name")}<input id="scene-name" maxlength="50" value="${esc(draft.name)}"></label><label>${t("Color")}<input id="scene-color" type="color" value="${draft.color}"></label></div>
      <div class="settings-row"><label>${t("Volume")} <b id="scene-volume-value">${draft.volume}%</b><input id="scene-volume-input" type="range" min="0" max="100" value="${draft.volume}" style="--range-value:${draft.volume}%"></label><label>${t("Fade in, sec.")}${numberInput(`id="fade-in" min="0" max="30" step="0.5" value="${draft.fadeIn}"`, t("Fade in"))}</label><label>${t("Fade out, sec.")}${numberInput(`id="fade-out" min="0" max="30" step="0.5" value="${draft.fadeOut}"`, t("Fade out"))}</label></div>
      <div class="tracks-title"><div><strong>${t("Tracks")}</strong><span>${t("Audio files or public HTTPS links")}</span></div><button type="button" id="choose-music" class="secondary">${t("♫ Library")}</button><button type="button" id="add-track" class="secondary">${plusIcon}<span>${t("Add track")}</span></button></div>
      <div class="track-list">${draft.tracks.map((track, index) => trackRow(track, index)).join("")}</div>
      <div class="dialog-actions"><span></span><button value="cancel" class="secondary">${t("Cancel")}</button><button type="button" id="save-scene" class="primary">${t("Save scene")}</button></div>`;
    wireDraft();
  };
  const syncDraft = () => {
    draft.name = byId<HTMLInputElement>("scene-name").value;
    draft.icon = byId<HTMLInputElement>("scene-icon").value;
    draft.color = byId<HTMLInputElement>("scene-color").value;
    draft.volume = Number(byId<HTMLInputElement>("scene-volume-input").value);
    draft.fadeIn = Number(byId<HTMLInputElement>("fade-in").value);
    draft.fadeOut = Number(byId<HTMLInputElement>("fade-out").value);
    document.querySelectorAll<HTMLElement>("[data-track-row]").forEach(row => {
      const track = draft.tracks[Number(row.dataset.trackRow)];
      track.name = row.querySelector<HTMLInputElement>("[data-field=name]")!.value;
      track.url = row.querySelector<HTMLInputElement>("[data-field=url]")!.value.trim();
      track.kind = row.querySelector<HTMLSelectElement>("[data-field=kind]")!.value as SourceKind;
      track.volume = Number(row.querySelector<HTMLInputElement>("[data-field=volume]")!.value);
      track.muted = row.querySelector<HTMLInputElement>("[data-field=muted]")!.checked;
      track.loop = row.querySelector<HTMLInputElement>("[data-field=loop]")!.checked;
      track.delayMin = Number(row.querySelector<HTMLInputElement>("[data-field=delayMin]")!.value);
      track.delayMax = Number(row.querySelector<HTMLInputElement>("[data-field=delayMax]")!.value);
    });
  };
  const wireDraft = () => {
    wireEmojiPickers(dialog);
    wireNumberSteppers(dialog);
    const normalizeUrlInput = (input: HTMLInputElement) => {
      const before = input.value.trim();
      const normalized = normalizeAudioUrl(before);
      if (normalized === before) return;
      input.value = normalized;
      toast(t("Dropbox link prepared for playback"));
    };
    document.querySelectorAll<HTMLInputElement>("[data-field=url]").forEach(input => {
      const hint = document.createElement("small");
      hint.className = "source-hint";
      input.after(hint);
      const detect = () => {
        const value = input.value.trim();
        const type = detectSource(value);
        hint.textContent = !value ? "" : type === "YouTube" ? youtubeHint() : type === "Suno" ? sunoMessage() : t(type);
        hint.classList.toggle("failed", type === "YouTube" || type === "Suno" || type === "Invalid URL");
        if (uploadedSource(value)) {
          const kind = input.closest(".track-main")!.querySelector<HTMLSelectElement>("select")!;
          kind.value = "audio";
          kind.disabled = true;
          input.readOnly = true;
          input.hidden = true;
          const replace = document.createElement("button");
          replace.type = "button";
          replace.className = "secondary";
          replace.textContent = t("Replace");
          replace.onclick = () => chooseMusic(Number(input.closest<HTMLElement>("[data-track-row]")!.dataset.trackRow));
          hint.append(" ", replace);
        }
      };
      detect();
      input.addEventListener("input", detect);
      input.addEventListener("change", () => normalizeUrlInput(input));
      input.addEventListener("paste", () => window.setTimeout(() => normalizeUrlInput(input), 0));
    });
    byId<HTMLInputElement>("scene-volume-input").oninput = event => {
      const input = event.target as HTMLInputElement;
      input.style.setProperty("--range-value", `${input.value}%`);
      byId("scene-volume-value").textContent = `${input.value}%`;
    };
    function chooseMusic(target?: number) {
      syncDraft();
      const index = target ?? draft.tracks.findIndex(track => !track.url || ["YouTube", "Suno"].includes(detectSource(track.url)));
      if (index < 0 && draft.tracks.length >= LIBRARY_LIMITS.tracksPerScene) return toast(t("Track limit reached."), true);
      musicLibrary(t("Use track"), track => {
        if (index < 0) draft.tracks.push(track);
        else Object.assign(draft.tracks[index], { name: track.name, url: track.url, kind: track.kind });
        draw();
      }, draft);
    }
    byId("choose-music").onclick = () => chooseMusic();
    byId<HTMLButtonElement>("add-track").onclick = () => {
      syncDraft();
      if (draft.tracks.length >= LIBRARY_LIMITS.tracksPerScene) {
        toast(t("Track limit reached."), true);
        return;
      }
      draft.tracks.push(newTrack());
      draw();
    };
    document.querySelectorAll<HTMLButtonElement>("[data-remove-track]").forEach(button => button.onclick = () => { syncDraft(); draft.tracks.splice(Number(button.dataset.removeTrack), 1); draw(); });
    byId<HTMLButtonElement>("save-scene").onclick = async () => {
      syncDraft(); draft.name = draft.name.trim();
      if (!draft.name) return toast(t("Enter a scene name"), true);
      if (!draft.tracks.length || draft.tracks.some(track => !track.url)) return toast(t("Every track needs a URL"), true);
      let normalizedDropboxLinks = 0;
      for (const track of draft.tracks) {
        const normalized = normalizeAudioUrl(track.url);
        if (normalized !== track.url) normalizedDropboxLinks += 1;
        track.url = normalized;
      }
      if (draft.tracks.some(track => !validSourceUrl(track.url))) return toast(t("Use a public HTTPS audio URL without private parameters."), true);
      if (draft.tracks.some(track => detectSource(track.url) === "Suno")) return toast(sunoMessage(), true);
      for (const track of draft.tracks) {
        const unchanged = existing?.tracks.some(old => old.id === track.id && old.url === track.url);
        if (unchanged) continue;
        if (detectSource(track.url) === "YouTube") return toast(youtubeHint(), true);
        if (track.kind === "youtube") track.kind = "auto";
        if (!shareable(track.url)) return toast(t("Use a public HTTPS audio URL without private parameters."), true);
      }
      if (!validScene(draft)) return toast(t("Check the scene fields and track settings"), true);
      const next = existing ? { ...library, scenes: library.scenes.map(scene => scene.id === existing.id ? draft : scene) } : { ...library, scenes: [...library.scenes, draft] };
      if (!validLibrary(next)) return toast(t("Check the library size and total track count."), true);
      library = next;
      dialog.close(); await persist();
      if (isActive(draft.id)) await publish({ ...playback, active: playback.active.map(item => item.scene.id === draft.id ? { ...item, scene: draft } : item) });
      if (normalizedDropboxLinks > 0) toast(t("Dropbox link prepared for playback"));
    };
  };
  draw();
}

function trackRow(track: Track, index: number) {
  return `<div class="track-row" data-track-row="${index}">
    <div class="track-number">${index + 1}</div><div class="track-main"><div class="track-top"><input data-field="name" maxlength="80" value="${esc(track.name)}" placeholder="${t("Name")}"><select data-field="kind"><option value="auto" ${track.kind === "auto" ? "selected" : ""}>${t("Auto")}</option><option value="audio" ${track.kind === "audio" ? "selected" : ""}>${t("Audio file")}</option>${track.kind === "youtube" ? '<option value="youtube" selected disabled>YouTube</option>' : ""}</select><button type="button" data-remove-track="${index}">×</button></div><input data-field="url" class="url" maxlength="2048" value="${esc(track.url)}" placeholder="https://…"></div>
    <div class="track-options"><label>${t("Volume")} ${numberInput(`data-field="volume" min="0" max="100" value="${track.volume}"`, t("Track volume"))}</label><label class="check"><input data-field="muted" type="checkbox" ${track.muted ? "checked" : ""}> ${t("Mute")}</label><label class="check"><input data-field="loop" type="checkbox" ${track.loop ? "checked" : ""}> ${t("Loop")}</label><label>${t("Delay")} ${numberInput(`data-field="delayMin" min="0" max="3600" value="${track.delayMin}"`, t("Minimum delay"))}—${numberInput(`data-field="delayMax" min="0" max="3600" value="${track.delayMax}"`, t("Maximum delay"))} ${t("sec.")}</label></div>
  </div>`;
}

function numberInput(attributes: string, label: string) {
  return `<span class="number-stepper"><input type="number" ${attributes}><span class="number-stepper-buttons"><button type="button" data-number-step="up" aria-label="+ ${label}"><i></i></button><button type="button" data-number-step="down" aria-label="− ${label}"><i></i></button></span></span>`;
}

function wireNumberSteppers(root: ParentNode) {
  root.querySelectorAll<HTMLButtonElement>("[data-number-step]").forEach(button => button.onclick = () => {
    const input = button.closest<HTMLElement>(".number-stepper")?.querySelector<HTMLInputElement>('input[type="number"]');
    if (!input) return;
    button.dataset.numberStep === "up" ? input.stepUp() : input.stepDown();
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function deleteScene(id: string) {
  if (!confirm(t("Delete this scene?"))) return;
  library = { ...library, scenes: library.scenes.filter(scene => scene.id !== id) };
  await persist();
  if (isActive(id)) await publish({ ...playback, active: playback.active.filter(item => item.scene.id !== id) });
}

function openDeleteAllDialog() {
  const sceneCount = library.scenes.length;
  const folderCount = library.folders.length;
  const dialog = dialogShell(t("Delete folders and scenes?"), `
    <div class="delete-all-warning"><span>!</span><div><strong>${t("Folders")} · ${folderCount} / ${t("Scenes")} · ${sceneCount}</strong><p>${t("Playlists and effects will remain. Export a backup first.")}</p></div></div>
    <div class="dialog-actions delete-all-actions"><button type="button" id="backup-before-delete" class="secondary">${t("⇩ Export backup")}</button><button value="cancel" class="secondary">${t("Cancel")}</button><button type="button" id="confirm-delete-all" class="danger-confirm">${t("Delete everything")}</button></div>`);
  byId<HTMLButtonElement>("backup-before-delete").onclick = exportLibrary;
  byId<HTMLButtonElement>("confirm-delete-all").onclick = async () => {
    library = { ...library, ...starterLibrary(t("My scenes")) };
    selectedFolder = library.folders[0].id;
    previewSceneId = null;
    dialog.close();
    await sendLocal({ type: "STOP_PREVIEW" });
    await persist();
    if (playback.active.length) await publish({ ...playback, active: [], status: "playing", pausedAt: undefined });
    toast(t("Library cleared"));
  };
}

function exportLibrary() {
  if (role !== "GM") return;
  const backup = libraryBackup(library);
  if (!backup) return toast(t("Backup blocked. Replace legacy URLs with private parameters or fragments."), true);
  const blob = new Blob([backup], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob); link.download = `owlbear-bard-${new Date().toISOString().slice(0, 10)}.obard`;
  link.click(); URL.revokeObjectURL(link.href); toast(t("Backup saved"));
}

async function importLibrary(file?: File) {
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) return toast(t("This library is too large. The maximum import size is 5 MB."), true);
  try {
    const parsed = parseImportedLibrary(JSON.parse(await file.text()));
    const data = parsed.library;
    const previousSceneIds = new Set(library.scenes.map(scene => scene.id));
    const firstImportedScene = data.scenes.find(scene => !previousSceneIds.has(scene.id));
    if (now) command({ type: "STOP" });
    library = migrateLibrary(data);
    selectedFolder = firstImportedScene?.folderId || library.scenes[0]?.folderId || library.folders[0]?.id || "";
    await persist();
    const trackCount = library.scenes.reduce((total, scene) => total + scene.tracks.length, 0);
    toast([bi("Imported", "Импортировано"), t("Folders"), library.folders.length, t("Scenes"), library.scenes.length, t("Tracks"), trackCount].join(" · "));
  } catch { toast(t("Could not import this file. Use an Owlbear Bard, Ambient Forge or Djinni library."), true); }
}

function statusText() {
  if (isPreview) return t("Preview · Scenes are temporary");
  if (!navigator.onLine) return t("Offline · waiting for connection");
  if (!room.leader) return t("Waiting for a GM");
  if (!lastSnapshot || Date.now() - lastSnapshot > 25000) return t("Synchronizing…");
  const connection = room.controls ? t("Connected · GM") : room.gm ? t("Another GM controls playback") : t("Connected");
  const active = !!now || playback.active.length > 0;
  const state = !audioEnabled ? "Audio off" : !active ? "Ready" : globallyPaused() ? "Paused" : "Playing";
  return connection + " · " + t(state);
}

function refreshStatus() {
  const label = document.getElementById("connection");
  if (label) label.title = label.textContent = statusText();
}

function requestState() {
  void room.requests.send("panel", 1500, () =>
    broadcast(CHANNEL, { type: "REQUEST_STATE" } satisfies SyncMessage, { destination: "LOCAL" }));
}

async function startOwlbear() {
  const waiting = () => { app.textContent = t("Synchronizing…"); };
  waiting();
  [, library] = await Promise.all([room.start(waiting), loadLibrary(t("My scenes")).then(migrateLibrary)]);
  role = room.controls ? "GM" : "PLAYER";
  OBR.broadcast.onMessage(LOCAL_CHANNEL, ({ data, connectionId }) => {
    if (connectionId !== room.self) return;
    if (isHealth(data)) {
      if (data.offset !== undefined && !room.controls) room.offset = data.offset;
      const changed = audioEnabled !== data.enabled || issue !== data.issue;
      audioEnabled = data.enabled;
      issue = data.issue;
      if (changed) render();
      return;
    }
    if (!room.controls || !validLocalMessage(data)) return;
    if (data.type === "QUEUE_FILES") queuedFiles = new Set(data.urls);
    if (data.type !== "PREVIEW_DONE" || audition?.id !== data.id) return;
    audition.done(data.failed);
    audition = undefined;
  });
  listenMusic(room, event => {
    if (event.type !== "NOW" || event.revision <= revision) return;
    revision = event.revision;
    lastSnapshot = Date.now();
    const next = event.current;
    // Ordinary clock updates should not replace focused controls or interrupt a drag.
    if (now && next && now.instance === next.instance && now.paused === next.paused
      && now.duration === next.duration && now.seekable === next.seekable && now.failed === next.failed
      && now.index === next.index && now.shuffle === next.shuffle
      && now.repeat === next.repeat && now.count === next.count) {
      Object.assign(now, next);
      const row = app.querySelector<HTMLElement>('.mix-row[data-scene-id=""]');
      const volume = row?.querySelector("input");
      if (row && volume && !volume.matches(":active")) {
        volume.value = String(next.song.volume);
        volume.style.setProperty("--range-value", volume.value + "%");
        row.querySelector("output")!.textContent = volume.value + "%";
      }
      refreshStatus();
      return;
    }
    if (now === null && next === null) { refreshStatus(); return; }
    now = next;
    render();
  });
  selectedFolder = library.folders[0]?.id || "";
  OBR.broadcast.onMessage(CHANNEL, ({ data, connectionId }) => {
    if (!room.leader || (!room.fromLeader(connectionId) && connectionId !== room.self) || !validSyncMessage(data) || data.type !== "STATE") return;
    if (data.state.revision <= playback.revision) return;
    playback = room.controls ? data.state : publicMix(data.state);
    render();
  });
  room.changed = () => {
    controls.clear();
    role = room.controls ? "GM" : "PLAYER";
    section = "Scenes";
    document.querySelectorAll("dialog").forEach(dialog => dialog.close());
    queuedFiles.clear();
    audition = undefined;
    playback = emptyState();
    now = null;
    revision = lastSnapshot = 0;
    render();
    requestState();
  };
  window.addEventListener("pagehide", () => controls.flush());
  window.addEventListener("offline", refreshStatus);
  window.addEventListener("online", () => controls.run("online", 3000, () => {
    void room.refresh().then(requestState).catch(refreshStatus);
  }));
  window.setInterval(() => {
    refreshStatus();
    if (navigator.onLine && (!lastSnapshot || Date.now() - lastSnapshot > 25000)) {
      void room.refresh().then(requestState).catch(refreshStatus);
    }
  }, 15000);
  render();
  setMaster(master.volume, master.muted);
  requestState();
}

if (isPreview) {
  role = "GM";
  const folderId = library.folders[0].id;
  library.scenes = [
    { id: "preview-tavern", folderId, name: t("Roadside Tavern"), icon: "🍺", color: "#9b6bff", volume: 78, fadeIn: 2, fadeOut: 4, tracks: [{ ...newTrack(), name: t("Music"), url: "https://example.com/music.mp3" }, { ...newTrack(), name: t("Fireplace"), url: "https://example.com/fire.ogg", volume: 45 }] },
    { id: "preview-rain", folderId, name: t("Night Storm"), icon: "⛈️", color: "#4e91e8", volume: 64, fadeIn: 1, fadeOut: 5, tracks: [{ ...newTrack(), name: t("Rain"), url: "https://example.com/rain.ogg" }] },
  ];
  render();
} else {
  let started = false;
  OBR.onReady(() => {
    if (started) return;
    started = true;
    void startOwlbear().catch(() => {
      app.textContent = t("Connection failed. Reopen Owlbear Bard.");
    });
  });
}
