import { icon, Icon } from "./icons";
import { clock, t } from "./i18n";
import { PlaybackState, Collection, detectSource, normalizeAudioUrl, shareable, Playlist, Song, validSong } from "./model";
import { Command, NowPlaying, position, validMessage } from "./queue";

export const esc = (value: string) => value.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

const repeatLabels = { off: "Off", one: "One track", all: "All tracks" };
const volume = (song: Song) => `<label class="level"><input type="range" aria-label="${t("Volume")} · ${esc(song.name)}"
  value="${song.volume}" style="--range-value:${song.volume}%"><output>${song.volume}%</output></label>`;

export function collectionView(library: Collection, section: "Playlists" | "Effects", now: NowPlaying | null) {
  const effects = section === "Effects";
  const items = effects ? library.effects : library.playlists;
  return `<main class="collection">
    <div class="scene-heading"><h2>${t(section)}</h2><button class="primary" id="create-item">＋ ${t(effects ? "New effect" : "New playlist")}</button></div>
    <p>${t("Playlists and effects play for everyone over the scenes.")}</p>
    <div class="tiles">${items.map(item => `<article data-item class="tile ${!effects && now?.listId === item.id ? "active" : ""}">
      <button class="start" title="${t("Play for everyone")}" ${"tracks" in item && !item.tracks.length ? "disabled" : ""}>▶ <strong>${esc(item.name)}</strong></button>
      <button class="edit" title="${t("Edit")}">✎</button><button class="remove" title="${t("Delete")}">×</button>
      ${"tracks" in item ? `<small>${item.tracks.length} · ${item.shuffle ? t("Shuffle") + " · " : ""}${t(repeatLabels[item.repeat])}</small>` : volume(item)}
    </article>`).join("")}</div>
    ${items.length ? "" : `<div class="blank"><div>♫</div><span>${t(effects ? "Add short sounds to play over the mix." : "Add tracks from your library or paste an audio link.")}</span></div>`}
  </main>`;
}

export function transport(now: NowPlaying, gm: boolean) {
  const button = (op: Command["type"], title: string, glyph: Icon, active = false) =>
    `<button data-op="${op}" title="${title}" aria-label="${title}" class="${active ? "active" : ""}">${icon(glyph)}${op === "REPEAT" && now.repeat === "one" ? "<sup>1</sup>" : ""}</button>`;
  return `<section class="deck">
    <div class="deck-label">${t("Now playing")}</div>
    <div class="song-title">${icon("disc")}<div><strong>${esc(now.song.name)}</strong>
      <small>${now.failed ? t("Enable audio and check the source.") : (now.paused ? t("Paused") + " · " : "") + esc(now.title) + " · " + (now.index + 1) + " " + t("of") + " " + now.count}</small></div></div>
    <div class="timeline"><input aria-label="${t("Seek")}" type="range" step="0.1" max="${now.duration}" ${!gm || !now.seekable ? "disabled" : ""}>
    <time></time><span>${clock(now.duration || NaN)}</span></div>
    ${gm ? `<div class="deck-buttons">
      ${button("SHUFFLE", t("Shuffle"), "shuffle", now.shuffle)}
      ${button("PREVIOUS", t("Previous"), "prev")}
      ${now.paused ? button("RESUME", t("Resume"), "play") : button("PAUSE", t("Pause"), "pause")}
      ${button("NEXT", t("Next"), "next")}
      ${button("REPEAT", t("Repeat") + " · " + t(repeatLabels[now.repeat]), "repeat", now.repeat !== "off")}
    </div>` : ""}</section>`;
}

export function mixerRows(now: NowPlaying | null, playback: PlaybackState, gm: boolean) {
  const row = (song: Song, glyph: Icon, paused: boolean, info: string, scene = "", locked = false) =>
    `<div class="mix-row" data-scene-id="${esc(scene)}" data-track-id="${esc(song.id)}">
      ${icon(glyph)}
      <div><span title="${esc(info)}">${esc(song.name)}${paused ? " · " + t("Paused") : ""}</span>
        ${gm ? `<input type="range" aria-label="${t("Volume")} · ${esc(song.name)}" value="${song.volume}" style="--range-value:${song.volume}%">` : ""}</div>
      ${gm ? `<output>${song.volume}%</output>
      <button class="toggle" title="${t(paused ? "Resume" : "Pause")}" ${locked ? "disabled" : ""}>${icon(paused ? "play" : "pause")}</button>
      <button class="stop" title="${t("Stop")}">${icon("stop")}</button>` : ""}</div>`;
  const items = playback.active.flatMap(({ scene, pausedAt }) => scene.tracks.map(track => {
    const locked = pausedAt !== undefined || playback.status === "paused";
    const glyph = /rain|дожд/i.test(track.name) ? "rain" : /city|город/i.test(track.name) ? "city" : "wave";
    return row(track.muted ? { ...track, volume: 0 } : track, glyph, locked || track.heldAt !== undefined, scene.name, scene.id, locked);
  }));
  if (now) items.unshift(row(now.song, "note", now.paused, now.title));
  return items.length ? `<section class="active-mix"><h2>${t("Active tracks")}</h2>${items.join("")}</section>` : "";
}

export function quickEffects(effects: Song[]) {
  const glyphs: Icon[] = ["bolt", "fire", "door", "bell"];
  return `<section class="quick"><h2>${t("Quick effects")}</h2>
    ${effects.length ? `<div>${effects.map((effect, i) => `<button data-quick="${i}" title="${esc(effect.name)}">
      ${icon(glyphs[i % 4])}<span>${esc(effect.name)}</span></button>`).join("")}</div>`
      : `<button class="secondary" data-tab="Effects">＋ ${t("Add effects")}</button>`}
    </section>`;
}

let timer: number | undefined;

export function wireTransport(now: NowPlaying | null, send: (command: Command) => void, time = Date.now) {
  window.clearInterval(timer);
  if (!now) return;
  const root = document.querySelector<HTMLElement>(".deck")!;
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-op]")) {
    button.onclick = () => send({ type: button.dataset.op } as Command);
  }
  const seek = root.querySelector<HTMLInputElement>(".timeline input")!;
  let dragging = false;
  const tick = () => {
    const current = dragging ? Number(seek.value) : position(now, time());
    if (!dragging) seek.value = String(current);
    seek.style.setProperty("--range-value", (now.duration ? 100 * current / now.duration : 0) + "%");
    root.querySelector("time")!.textContent = clock(current);
  };
  seek.oninput = () => { dragging = true; tick(); };
  seek.onchange = () => { dragging = false; send({ type: "SEEK", value: Number(seek.value) }); };
  seek.onpointercancel = () => { dragging = false; };
  tick();
  timer = window.setInterval(tick, 300);
}

type EditorActions = {
  pick: (draft: Playlist, add: (track: Song) => void) => void;
  error: (message: string) => void;
  save: (entry: Playlist | Song) => void;
};

export function editor(dialog: HTMLDialogElement, effect: boolean, item: Playlist | Song | undefined, actions: EditorActions) {
  const draft: Playlist = item && "tracks" in item ? structuredClone(item) : {
    id: item?.id || crypto.randomUUID(), name: item?.name || "", repeat: "off", shuffle: false,
    tracks: item && !("tracks" in item) ? [structuredClone(item)] : [],
  };
  const form = dialog.querySelector("form")!;
  form.insertAdjacentHTML("beforeend", `<div class="list-fields">
    <input id="list-title" maxlength="80" placeholder="${t("Name")}" aria-label="${t("Name")}" value="${esc(draft.name)}">
    ${effect ? "" : `<label><input id="shuffle" type="checkbox" ${draft.shuffle ? "checked" : ""}>${t("Shuffle")}</label>
      <select id="repeat" aria-label="${t("Repeat")}">${Object.entries(repeatLabels).map(([key, label]) =>
        `<option value="${key}" ${key === draft.repeat ? "selected" : ""}>${t(label)}</option>`).join("")}</select>`}
    </div>
    <div class="list-fields">
      <button type="button" class="secondary" id="browse">♫ ${t("From library")}</button>
      <input id="external" maxlength="2048" placeholder="${t("Direct audio URL")}" aria-label="${t("Direct audio URL")}">
      <button type="button" class="secondary" id="add-link">${t("Add link")}</button>
    </div>
    <div id="entries"></div>
    <div class="dialog-actions"><span></span><button value="cancel" class="secondary">${t("Cancel")}</button>
      <button type="button" id="commit" class="primary">${t("Save")}</button></div>`);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => form.querySelector<T>(selector)!;
  const title = get<HTMLInputElement>("#list-title");
  const external = get<HTMLInputElement>("#external");
  const entries = get("#entries");
  let dragged = -1;

  function move(from: number, to: number) {
    if (from < 0 || to < 0 || from === to || to >= draft.tracks.length) return;
    draft.tracks.splice(to, 0, ...draft.tracks.splice(from, 1));
    draw();
  }

  function draw() {
    entries.innerHTML = draft.tracks.map((track, i) => `<div class="entry" draggable="${!effect}">
      ${effect ? "" : `<span title="${t("Drag to reorder")}">⠿ ${i + 1}</span>
      <input maxlength="80" aria-label="${t("Name")}" value="${esc(track.name)}">`}
      ${effect ? `<small>${esc(track.name)}</small>` : ""}${volume(track)}
      ${effect ? "" : `<button type="button" title="${t("Move up")}" class="up" ${i ? "" : "disabled"}>↑</button>
      <button type="button" title="${t("Move down")}" class="down" ${i + 1 === draft.tracks.length ? "disabled" : ""}>↓</button>`}
      <button type="button" title="${t("Remove")}" class="remove">×</button></div>`).join("");
    entries.querySelectorAll<HTMLElement>(".entry").forEach((row, i) => {
      const song = draft.tracks[i];
      const level = row.querySelector<HTMLInputElement>("[type=range]")!;
      level.oninput = () => {
        song.volume = Number(level.value);
        level.style.setProperty("--range-value", level.value + "%");
        row.querySelector("output")!.textContent = level.value + "%";
      };
      row.querySelector<HTMLButtonElement>(".remove")!.onclick = () => { draft.tracks.splice(i, 1); draw(); };
      if (effect) return;
      const name = row.querySelector("input")!;
      name.oninput = () => { song.name = name.value.trim(); };
      row.querySelector<HTMLButtonElement>(".up")!.onclick = () => move(i, i - 1);
      row.querySelector<HTMLButtonElement>(".down")!.onclick = () => move(i, i + 1);
      row.ondragstart = e => { dragged = i; e.dataTransfer?.setData("text/plain", String(i)); };
      row.ondragend = () => { dragged = -1; };
      row.ondragover = e => { e.preventDefault(); row.classList.add("over"); };
      row.ondragleave = () => row.classList.remove("over");
      row.ondrop = e => { e.preventDefault(); row.classList.remove("over"); move(dragged, i); dragged = -1; };
    });
  }

  function add({ url, name }: Pick<Song, "name" | "url">) {
    const song = { id: crypto.randomUUID(), name, url, volume: 100 };
    if (effect) {
      draft.tracks = [song];
      if (!title.value.trim()) title.value = name;
    } else draft.tracks.push(song);
    draw();
  }
  function addLink() {
    const url = normalizeAudioUrl(external.value);
    const type = detectSource(url);
    if (type === "Suno") return actions.error(t("Suno links cannot play here. If you have permission, download the audio in Suno and upload it via Library."));
    if (type === "YouTube") return actions.error(t("Use an audio file or direct link. YouTube requires a visible player."));
    if (!shareable(url)) return actions.error(t("Use a public HTTPS audio URL without private parameters."));
    const name = (url.split(/[?#]/)[0].split("/").pop() || t("New track")).slice(0, 80);
    add({ name, url });
    external.value = "";
  }
  get("#browse").onclick = () => actions.pick(draft, add);
  get("#add-link").onclick = addLink;
  form.onkeydown = e => {
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (e.target === external) addLink();
    }
  };
  get("#commit").onclick = () => {
    if (external.value.trim()) { addLink(); if (external.value.trim()) return; }
    draft.name = title.value.trim();
    if (!draft.name || draft.tracks.some(song => !validSong(song))) return actions.error(t("Enter a track name."));
    if (effect) {
      if (!draft.tracks.length) return actions.error(t("Add a track first."));
      return actions.save({ ...draft.tracks[0], name: draft.name, id: draft.id });
    }
    draft.shuffle = get<HTMLInputElement>("#shuffle").checked;
    draft.repeat = get<HTMLSelectElement>("#repeat").value as Playlist["repeat"];
    if (draft.tracks.length && !validMessage({ type: "START", list: draft })) return actions.error(t("Playlist exceeds the 15 KiB message limit."));
    actions.save(draft);
  };
  draw();
  title.focus();
}
