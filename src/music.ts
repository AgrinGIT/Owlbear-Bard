import { bilingual as bi, clock, language, t } from "./i18n";

const durations = new Map<string, number>();

export function filterSongs(items: Song[], query: string, folder: string, key: string, reverse: boolean,
  times: Map<string, number>) {
  const search = query.trim().toLocaleLowerCase();
  const byName = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
  return items.filter(song => (!folder || song.folder === folder) && song.name.toLocaleLowerCase().includes(search))
    .sort((a, b) => {
      const x = times.get(a.id), y = times.get(b.id);
      if (key === "duration" && (x === undefined) !== (y === undefined)) return x === undefined ? 1 : -1;
      const delta = key === "addedAt" ? a.addedAt - b.addedAt : key === "duration" ? (x ?? 0) - (y ?? 0) : 0;
      return (reverse ? -1 : 1) * (delta || byName.compare(a.name, b.name));
    });
}

type Song = { addedAt: number; id: string; name: string; folder: string; format: string; size: number };
type Grant = { id: string; label: string; expires: number; claimed: number; scope: "selected" | "library"; files: string[] };
type Catalog = { warning?: boolean; reserved?: number; items: Song[]; used: number; limits: { total: number; file: number; count: number } };
type Options = {
  manager: boolean;
  preview: (url: string, name: string, done: (failed: boolean) => void) => boolean;
  stopPreview: () => void;
  play: (url: string, name: string) => void;
  action: string;
  pick: (url: string, name: string) => void;
  inUse: (url: string) => boolean;
  authorized: () => void;
};

const sizeLabel = (bytes: number) => bytes < 1024 ** 2
  ? Math.ceil(bytes / 1024) + bi(" KiB", " КиБ") : Number((bytes / 1024 ** 2).toFixed(1)) + bi(" MiB", " МиБ");
const message = (error: unknown) => error instanceof Error ? t(error.message) : t("Request failed.");
const fields = (name: string, folder: string) => ({
  "X-Name": encodeURIComponent(name.trim()), "X-Folder": encodeURIComponent(folder.trim()), "X-Bard": "1",
});

async function api<T>(path: string, method = "GET", headers = {}): Promise<T> {
  const response = await fetch("/api/" + path, { method, redirect: "error", headers: { "X-Bard": "1", ...headers } });
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error(t("Start npm run dev:r2 and open the extension on port 8787."));
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || t("Music service unavailable.")), {
    cloud: data.cloud === true, status: response.status,
  });
  return data;
}

function upload(file: File, folder: string, progress: HTMLProgressElement) {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (!ext || !["mp3", "ogg", "wav", "m4a"].includes(ext)) throw new Error(t("Unsupported file extension."));
  const name = file.name.slice(0, -ext.length - 1).trim().slice(0, 80) || t("Untitled");
  return new Promise<boolean>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/music");
    request.responseType = "json";
    for (const [key, value] of Object.entries(fields(name, folder))) request.setRequestHeader(key, value);
    request.setRequestHeader("X-Format", ext);
    request.upload.onprogress = event => { progress.value = Math.min(99, event.loaded / file.size * 100); };
    request.onerror = () => reject(new Error(t("Upload interrupted.")));
    request.onload = () => {
      if (!request.response?.id) return reject(new Error(request.response?.error || t("Upload failed.")));
      progress.value = 100;
      resolve(request.response.duplicate);
    };
    request.send(file);
  });
}

export function openMusic(options: Options) {
  const dialog = document.createElement("dialog");
  dialog.className = "music wide";
  dialog.innerHTML = `<section>
    <div class="dialog-head"><h2>${t("Music library")}</h2><button class="dialog-x" aria-label="${t("Close")}">×</button></div>
    <p class="music-status" role="status">${t("Connecting…")}</p>
    <div class="access" hidden>
      <input type="password" aria-label="${t("Access code")}" placeholder="${t("Access code")}" autocomplete="off">
      <button class="primary">${t("Connect")}</button>
    </div>
    <button class="disconnect secondary" hidden>${t("Sign out of cloud audio")}</button>
    <div class="catalog" hidden>
      <p class="budget failed" role="alert" hidden></p>
      <div class="music-tools">
        <select aria-label="${t("Filter folder")}"></select>
        <input class="destination" list="music-folders" maxlength="40" placeholder="${t("Upload folder")}" aria-label="${t("Upload folder")}">
        <datalist id="music-folders"></datalist>
      </div>
      <button class="drop">${t("Choose files or drop here")} <small>${t("MP3 · WAV · OGG · M4A · 25 MiB each")}</small></button>
      <input type="file" multiple hidden accept=".mp3,.wav,.ogg,.m4a">
      <div class="queue" aria-live="polite"></div>
      <div class="music-tools filters">
        <input type="search" placeholder="${t("Search tracks")}" aria-label="${t("Search tracks")}">
        <select class="sort" aria-label="${t("Sort by")}"><option value="name">${t("Name")}</option><option value="duration">${t("Duration")}</option><option value="addedAt">${t("Date added")}</option></select>
        <button class="secondary direction" title="${t("Reverse order")}">⇅</button>
      </div>
      <div class="bulk"><input type="checkbox" class="all" aria-label="${t("Select all")}"><span class="count"></span>
        <button class="move">${t("Move")}</button><button class="erase">${t("Delete")}</button></div>
      <div class="music-tools move-fields" hidden>
        <input list="music-folders" maxlength="40" aria-label="${t("Move to folder")}" placeholder="${t("Unfiled")}">
        <button class="primary apply-move">${t("Move")}</button>
        <button class="secondary cancel-move">${t("Cancel")}</button>
      </div>
      <details class="grants" hidden>
        <summary>${t("Listener access")}</summary>
        <p>${t("Choose the tracks below or grant access to all current and future audio in this library.")}</p>
        <select class="grant-scope" aria-label="${t("Listening permissions")}">
          <option value="selected">${t("Selected tracks only")}</option>
          <option value="library">${t("Entire library, including future uploads")}</option>
        </select>
        <div class="music-tools">
          <input maxlength="40" aria-label="${t("Listener name")}" placeholder="${t("Listener name")}">
          <button class="primary invite" disabled>${t("Invite")}</button>
          <button class="secondary cancel-invite" hidden>${t("Cancel")}</button>
        </div>
        <label class="issued" hidden>${t("Send privately. Single use within 24 hours. Access lasts 30 days.")}
          <input readonly autocomplete="off">
        </label>
        <div class="listeners"></div>
      </details>
      <div class="songs"></div>
    </div>
  </section>`;
  document.body.append(dialog);
  dialog.showModal();
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const status = get(".music-status");
  const access = get(".access");
  const code = get<HTMLInputElement>(".access input");
  const catalog = get(".catalog");
  const filter = get<HTMLSelectElement>("select");
  const destination = get<HTMLInputElement>(".destination");
  const input = get<HTMLInputElement>("[type=file]");
  const drop = get<HTMLButtonElement>(".drop");
  const close = get<HTMLButtonElement>(".dialog-x");
  const queue = get(".queue");
  const grants = get<HTMLDetailsElement>(".grants");
  const invite = get<HTMLButtonElement>(".invite");
  const scope = get<HTMLSelectElement>(".grant-scope");
  const cancelEdit = get<HTMLButtonElement>(".cancel-invite");
  let editing: Grant | undefined;
  const label = get<HTMLInputElement>(".grants input");
  const issued = get<HTMLInputElement>(".issued input");
  const logout = get<HTMLButtonElement>(".disconnect");
  let cloud = false;
  let data: Catalog;
  let busy = false;
  close.onclick = () => dialog.close();
  const search = get<HTMLInputElement>("[type=search]");
  const sort = get<HTMLSelectElement>(".sort");
  const all = get<HTMLInputElement>(".all");
  const move = get<HTMLButtonElement>(".move");
  const moveFields = get(".move-fields");
  const targetFolder = get<HTMLInputElement>(".move-fields input");
  const erase = get<HTMLButtonElement>(".erase");
  const selected = new Set<string>();
  let reverse = false;
  let audition = "";
  const probes = new Map<string, () => void>();
  const pending: Song[] = [];
  const unavailable = new Set<string>();
  const blocked = t("Remove references and stop playback before deleting.");
  const stop = () => {
    if (audition) options.stopPreview();
    audition = "";
  };
  dialog.onclose = () => {
    stop();
    for (const release of probes.values()) release();
    issued.value = code.value = "";
    dialog.remove();
  };
  window.addEventListener("pagehide", stop, { once: true });
  dialog.addEventListener("close", () => window.removeEventListener("pagehide", stop));

  function measure() {
    while (dialog.open && probes.size < 3 && pending.length) {
      const song = pending.shift()!;
      if (probes.has(song.id) || durations.has(song.id) || unavailable.has(song.id)) continue;
      const audio = new Audio();
      const timeout = window.setTimeout(() => finish(), 12000);
      const release = () => {
        clearTimeout(timeout);
        probes.delete(song.id);
        audio.onloadedmetadata = audio.onerror = null;
        audio.removeAttribute("src");
        audio.load();
      };
      const finish = () => {
        if (Number.isFinite(audio.duration)) durations.set(song.id, audio.duration);
        else unavailable.add(song.id);
        release();
        const label = dialog.querySelector<HTMLElement>('[data-duration="' + song.id + '"]');
        if (label) label.textContent = clock(durations.get(song.id) ?? NaN);
        measure();
        if (!probes.size && sort.value === "duration") reorder();
      };
      probes.set(song.id, release);
      audio.preload = "metadata";
      audio.onloadedmetadata = audio.onerror = finish;
      audio.src = "/api/music/" + song.id;
    }
  }

  function visible() {
    return filterSongs(data.items, search.value, filter.value, sort.value, reverse, durations);
  }

  function reorder() {
    const list = get(".songs");
    const rows = new Map(Array.from(list.querySelectorAll<HTMLElement>(".song"), row => [row.dataset.id, row]));
    for (const song of visible()) {
      const row = rows.get(song.id);
      if (row) list.append(row);
    }
  }

  function selection() {
    const count = selected.size;
    const rows = get(".songs").querySelectorAll<HTMLInputElement>(".select-song");
    const checked = Array.from(rows).filter(row => row.checked).length;
    all.checked = checked > 0 && checked === rows.length;
    all.indeterminate = checked > 0 && !all.checked;
    move.disabled = erase.disabled = !!editing || !count;
    invite.disabled = (scope.value === "selected" && !count) || !label.value.trim();
    if (!count) moveFields.hidden = true;
    get(".count").textContent = String(count);
  }

  function reset() {
    // Filtering during an edit must not silently revoke hidden tracks.
    if (!editing) selected.clear();
    render();
  }
  search.oninput = reset;
  sort.onchange = () => { reverse = sort.value === "addedAt"; reorder(); };
  get(".direction").onclick = () => { reverse = !reverse; reorder(); };
  all.onchange = () => {
    for (const item of visible()) {
      if (all.checked) selected.add(item.id);
      else selected.delete(item.id);
    }
    render();
  };
  function used(song: Song) {
    return audition === song.id || options.inUse("/api/music/" + song.id);
  }
  function batch(remove: boolean) {
    const targets = data.items.filter(song => selected.has(song.id));
    if (remove && targets.some(used)) { status.textContent = blocked; return; }
    if (remove && !confirm(bi("Delete selected files?", "Удалить выбранные файлы?") + " (" + targets.length + ")")) return;
    const folder = targetFolder.value.trim();
    moveFields.hidden = true;
    void run(async () => {
      for (const song of targets) {
        if (remove && used(song)) throw new Error(blocked);
        await api("music/" + song.id, remove ? "DELETE" : "PATCH", remove ? {} : fields(song.name, folder));
        selected.delete(song.id);
      }
    });
  }
  move.onclick = () => {
    moveFields.hidden = false;
    targetFolder.value = destination.value;
    targetFolder.select();
    targetFolder.focus();
  };
  get(".cancel-move").onclick = () => { moveFields.hidden = true; move.focus(); };
  get(".apply-move").onclick = () => batch(false);
  targetFolder.onkeydown = event => {
    if (event.key === "Enter") batch(false);
    if (event.key === "Escape") {
      event.preventDefault();
      get(".cancel-move").click();
    }
  };
  erase.onclick = () => batch(true);

  dialog.oncancel = event => { if (busy) event.preventDefault(); };

  function render() {
    const list = get(".songs");
    list.replaceChildren();
    const songs = visible();
    if (!songs.length) list.textContent = t("No music here yet.");
    for (const song of songs) {
      const url = "/api/music/" + song.id;
      const row = document.createElement("div");
      row.className = "song";
      row.dataset.id = song.id;
      row.innerHTML = `<input class="select-song" type="checkbox"><label>${t("Name")}<input maxlength="80"></label><label>${t("Folder")}<input list="music-folders" maxlength="40" placeholder="${t("Unfiled")}"></label>
        <button class="secondary audition" title="${t("Preview locally")}">🎧</button>
        <button class="secondary play" title="${t("Play for everyone")}">▶</button>
        <button class="secondary save">${t("Save")}</button><button class="danger-text remove">${t("Delete")}</button>
        <button class="primary pick"></button>`;
      const [check, name, folder] = row.querySelectorAll("input");
      check.setAttribute("aria-label", song.name);
      check.checked = selected.has(song.id);
      check.onchange = () => { if (check.checked) selected.add(song.id); else selected.delete(song.id); selection(); };
      const preview = row.querySelector<HTMLButtonElement>(".audition")!;
      if (audition === song.id) { preview.textContent = "■"; preview.title = t("Stop preview"); }
      preview.onclick = () => {
        if (audition === song.id) stop();
        else {
          const started = options.preview(url, song.name, failed => {
            audition = "";
            if (failed) status.textContent = t("Enable audio and check the source.");
            render();
          });
          if (!started) return;
          audition = song.id;
        }
        render();
      };
      row.querySelector<HTMLButtonElement>(".play")!.onclick = () => {
        stop();
        options.play(url, song.name);
        dialog.close();
      };
      name.value = song.name;
      folder.value = song.folder;
      const detail = document.createElement("small");
      detail.textContent = song.format.toUpperCase() + " · " + sizeLabel(song.size);
      const length = document.createElement("span");
      length.dataset.duration = song.id;
      length.textContent = clock(durations.get(song.id) ?? NaN);
      detail.prepend(length, " · ");
      if (song.addedAt) detail.title = new Date(song.addedAt).toLocaleString(language);
      name.after(detail);
      const pick = row.querySelector<HTMLButtonElement>(".pick")!;
      pick.textContent = options.action;
      pick.onclick = () => { stop(); dialog.close(); options.pick(url, song.name); };
      row.querySelector<HTMLButtonElement>(".save")!.onclick = () => {
        if (!name.value.trim()) { status.textContent = t("Enter a track name."); return; }
        void run(() => api("music/" + song.id, "PATCH", fields(name.value, folder.value)));
      };
      const remove = row.querySelector<HTMLButtonElement>(".remove")!;
      if (used(song)) {
        remove.disabled = true;
        remove.textContent = t("In use");
        remove.title = blocked;
      }
      remove.onclick = () => {
        if (used(song)) { status.textContent = blocked; return; }
        if (confirm(t("Delete this audio file? Other libraries and backups may still use it."))) {
          void run(() => api("music/" + song.id, "DELETE"));
        }
      };
      list.append(row);
    }
    selection();
  }

  const clearInvite = () => { issued.value = ""; get(".issued").hidden = true; };
  issued.onclick = () => issued.select();
  label.oninput = scope.onchange = selection;
  function editAccess(row?: Grant) {
    editing = row;
    clearInvite();
    label.readOnly = !!row;
    label.value = row?.label ?? "";
    scope.value = row?.scope ?? "selected";
    invite.textContent = row ? t("Save") : t("Invite");
    cancelEdit.hidden = !row;
    moveFields.hidden = true;
    selected.clear();
    if (row) {
      search.value = filter.value = "";
      for (const id of row.files) selected.add(id);
      scope.focus();
    }
    render();
  }
  cancelEdit.onclick = () => editAccess();
  let loadRevision = 0;
  async function showListeners() {
    const listeners = get(".listeners");
    const revision = ++loadRevision;
    const rows = await api<Grant[]>("invites");
    if (revision !== loadRevision || !grants.open) return;
    listeners.replaceChildren();
    for (const row of rows) {
      const line = document.createElement("div");
      const edit = document.createElement("button");
      edit.className = "secondary";
      edit.textContent = t("Edit");
      edit.onclick = () => editAccess(row);
      const extend = document.createElement("button");
      extend.className = "secondary";
      extend.textContent = t("Extend 30 days");
      extend.hidden = !row.claimed;
      extend.onclick = () => {
        if (!confirm(t("Extend access by 30 days?") + " " + row.label)) return;
        void run(() => api("invites/" + row.id + "/extend", "POST", { "X-Expires": String(row.expires) }));
      };
      const revoke = document.createElement("button");
      revoke.className = "danger-text";
      revoke.textContent = t("Revoke");
      revoke.onclick = () => {
        if (!confirm(t("Revoke access?") + " " + row.label)) return;
        void run(async () => {
          await api("invites/" + row.id, "DELETE");
          if (editing?.id === row.id) editAccess();
          clearInvite();
        });
      };
      const expiry = new Date(row.expires * 1000).toLocaleString(language);
      const detail = document.createElement("span");
      const access = row.scope === "library" ? t("Entire library, including future uploads") : t("Selected tracks only") + " · " + row.files.length;
      detail.textContent = row.label + " · " + access + " · " + t(row.claimed ? "Active until" : "Claim by") + " " + expiry;
      line.append(detail, edit, extend, revoke);
      listeners.append(line);
    }
  }
  grants.ontoggle = () => {
    if (!grants.open) {
      clearInvite();
      if (editing || scope.value === "library") editAccess();
    }
    else void showListeners().catch(error => { status.textContent = message(error); });
  };
  invite.onclick = () => {
    const entire = scope.value === "library";
    if (entire && !confirm(t("Allow all current and future tracks in this library?") + " " + label.value.trim())) return;
    const headers = entire ? { "X-Access": "library" } : { "X-Access": "selected", "X-Files": [...selected].join(",") };
    void run(async () => {
      clearInvite();
      if (editing) {
        await api("invites/" + editing.id, "PATCH", headers);
        editAccess();
        return;
      }
      const result = await api<{code: string}>("invites", "POST", {
        ...headers, "X-Label": encodeURIComponent(label.value.trim()),
      });
      label.value = "";
      scope.value = "selected";
      issued.value = result.code;
      get(".issued").hidden = false;
    });
  };
  logout.onclick = async () => {
    if (busy || !confirm(t("Sign out of cloud audio? A listener will need a new invitation."))) return;
    logout.disabled = true;
    try {
      await api("session", "DELETE");
      dialog.close();
    } catch (error) { status.textContent = message(error); }
    finally { logout.disabled = false; }
  };

  async function refresh() {
    data = await api<Catalog>("music");
    const folders = [...new Set(data.items.map(item => item.folder).filter(Boolean))].sort();
    const previous = filter.value;
    filter.replaceChildren(new Option(t("All folders"), ""), ...folders.map(f => new Option(f, f)));
    if (folders.includes(previous)) filter.value = previous;
    get("datalist").replaceChildren(...folders.map(f => new Option(f, f)));
    status.textContent = `${cloud ? t("Cloud R2") : bi("Local R2", "Локальный R2")} · ${data.items.length + (data.reserved ?? 0)}/${data.limits.count} · ${sizeLabel(data.used)} / ${sizeLabel(data.limits.total)} · ${bi("Files persist after closing.", "Файлы сохраняются после закрытия.")}`;
    const budget = get(".budget");
    budget.hidden = !data.warning && !data.reserved;
    budget.textContent = [data.warning && t("Storage or file count has reached 80% of a limit."),
      data.reserved && t("Upload pending. Retry with the same file.")].filter(Boolean).join(" ");
    grants.hidden = !cloud;
    if (cloud && grants.open) await showListeners();
    pending.splice(0, pending.length, ...data.items);
    measure();
    if (!editing) selected.clear();
    else {
      const available = new Set(data.items.map(item => item.id));
      for (const id of selected) if (!available.has(id)) selected.delete(id);
    }
    catalog.hidden = false;
    render();
  }

  async function run(task: () => Promise<unknown>) {
    if (busy) return;
    busy = close.disabled = logout.disabled = catalog.inert = true;
    try { await task(); await refresh(); }
    catch (error) {
      try { await refresh(); } catch { /* keep original error */ }
      status.textContent = message(error);
    }
    finally { busy = close.disabled = logout.disabled = catalog.inert = false; }
  }

  function add(files: File[]) {
    if (busy || !files.length) return;
    queue.replaceChildren();
    filter.value = search.value = "";
    void run(async () => {
      for (const file of files) {
        const row = document.createElement("div");
        const progress = document.createElement("progress");
        progress.max = 100;
        progress.value = 0;
        progress.setAttribute("aria-label", file.name);
        const result = document.createElement("span");
        row.append(file.name, progress, result);
        queue.append(row);
        queue.scrollTop = queue.scrollHeight;
        try {
          if (!file.size || file.size > data.limits.file) throw new Error(t("Choose a non-empty file up to 25 MiB."));
          const duplicate = await upload(file, destination.value, progress);
          result.textContent = duplicate ? t("Already in library") : t("Uploaded");
        } catch (error) { result.textContent = message(error); result.className = "failed"; }
      }
    });
  }

  filter.onchange = () => { destination.value = filter.value; reset(); };
  drop.onclick = () => input.click();
  input.onchange = () => { add(Array.from(input.files || [])); input.value = ""; };
  // Inert controls still need an ancestor to prevent navigation on a second drop.
  dialog.ondragover = event => { event.preventDefault(); if (!busy) drop.classList.add("hover"); };
  dialog.ondragleave = () => drop.classList.remove("hover");
  dialog.ondrop = event => {
    event.preventDefault();
    drop.classList.remove("hover");
    if (!catalog.hidden) add(Array.from(event.dataTransfer?.files || []));
  };

  async function connect(login = false) {
    const button = get<HTMLButtonElement>(".access button");
    button.disabled = true;
    try {
      if (login) {
        const value = code.value.trim();
        code.value = "";
        await api("session", "POST", { "X-Code": value });
      }
      const session = await api<{owner: boolean; cloud?: boolean}>("session");
      cloud = !!session.cloud;
      logout.hidden = !cloud;
      if (options.manager && !session.owner) throw new Error(t("Owner access required."));
      access.hidden = true;
      if (login) options.authorized();
      if (options.manager) await refresh();
      else status.textContent = t("Connected. Enable audio to hear uploaded tracks.");
    } catch (error) {
      access.hidden = false;
      if (error instanceof Error && "cloud" in error && error.cloud) cloud = true;
      const hint = cloud ? t(options.manager ? "Use your private owner code." : "Use the single-use invitation from your host.")
        : t(options.manager ? "Paste the value after Owner in the current access.txt." : "Paste the value after Listener in the current access.txt.");
      if (cloud && error instanceof Error && error.message === "Access code required.") {
        status.textContent = login ? t("Session cookie blocked. Check browser permissions before trying again.") : hint;
      } else {
        status.textContent = message(error) + (["localhost", "127.0.0.1"].includes(location.hostname) && !cloud ? " " + hint : "");
      }
      code.focus();
    } finally { button.disabled = false; }
  }
  get(".access button").onclick = () => void connect(true);
  code.onkeydown = event => { if (event.key === "Enter") get(".access button").click(); };
  void connect();
}
