type Song = { id: string; name: string; folder: string; format: string; size: number };
type Catalog = { items: Song[]; used: number; limits: { total: number; file: number; count: number } };
type Options = {
  manager: boolean;
  action: string;
  pick: (url: string, name: string) => void;
  inUse: (url: string) => boolean;
  authorized: () => void;
};

const sizeLabel = (bytes: number) => bytes < 1024 ** 2
  ? Math.ceil(bytes / 1024) + " KiB" : Number((bytes / 1024 ** 2).toFixed(1)) + " MiB";
const message = (error: unknown) => error instanceof Error ? error.message : "Request failed.";
const fields = (name: string, folder: string) => ({
  "X-Name": encodeURIComponent(name.trim()), "X-Folder": encodeURIComponent(folder.trim()), "X-Bard": "1",
});

async function api<T>(path: string, method = "GET", headers = {}): Promise<T> {
  const response = await fetch("/api/" + path, { method, headers: { "X-Bard": "1", ...headers } });
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("Start npm run dev:r2 and open the extension on port 8787.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Music service unavailable.");
  return data;
}

function upload(file: File, folder: string, progress: HTMLProgressElement) {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (!ext || !["mp3", "ogg", "wav", "m4a"].includes(ext)) throw new Error("Unsupported file extension.");
  const name = file.name.slice(0, -ext.length - 1).trim().slice(0, 80) || "Untitled";
  return new Promise<boolean>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/music");
    request.responseType = "json";
    for (const [key, value] of Object.entries(fields(name, folder))) request.setRequestHeader(key, value);
    request.setRequestHeader("X-Format", ext);
    request.upload.onprogress = event => { progress.value = Math.min(99, event.loaded / file.size * 100); };
    request.onerror = () => reject(new Error("Upload interrupted."));
    request.onload = () => {
      if (!request.response?.id) return reject(new Error(request.response?.error || "Upload failed."));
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
    <div class="dialog-head"><h2>Music library</h2><button class="dialog-x" aria-label="Close">×</button></div>
    <p class="music-status" role="status">Connecting…</p>
    <div class="access" hidden>
      <input type="password" aria-label="Access code" placeholder="Access code" autocomplete="off">
      <button class="primary">Connect</button>
    </div>
    <div class="catalog" hidden>
      <div class="music-tools">
        <select aria-label="Filter folder"></select>
        <input class="destination" list="music-folders" maxlength="40" placeholder="Upload folder" aria-label="Upload folder">
        <datalist id="music-folders"></datalist>
      </div>
      <button class="drop">Choose files or drop here <small>MP3 · WAV · OGG · M4A · 25 MiB each</small></button>
      <input type="file" multiple hidden accept=".mp3,.wav,.ogg,.m4a">
      <div class="queue" aria-live="polite"></div>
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
  let data: Catalog;
  let busy = false;
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };

  function render() {
    const list = get(".songs");
    list.replaceChildren();
    const songs = data.items.filter(item => !filter.value || item.folder === filter.value)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!songs.length) list.textContent = "No music here yet.";
    for (const song of songs) {
      const url = "/api/music/" + song.id;
      const row = document.createElement("div");
      row.className = "song";
      row.innerHTML = `<label>Name<input maxlength="80"></label><label>Folder<input list="music-folders" maxlength="40" placeholder="Unfiled"></label>
        <button class="secondary save">Save</button><button class="danger-text remove">Delete</button>
        <button class="primary pick"></button>`;
      const [name, folder] = row.querySelectorAll("input");
      name.value = song.name;
      folder.value = song.folder;
      const detail = document.createElement("small");
      detail.textContent = song.format.toUpperCase() + " · " + sizeLabel(song.size);
      name.after(detail);
      const pick = row.querySelector<HTMLButtonElement>(".pick")!;
      pick.textContent = options.action;
      pick.onclick = () => { dialog.close(); options.pick(url, song.name); };
      row.querySelector<HTMLButtonElement>(".save")!.onclick = () => {
        if (!name.value.trim()) { status.textContent = "Enter a track name."; return; }
        void run(() => api("music/" + song.id, "PATCH", fields(name.value, folder.value)));
      };
      const remove = row.querySelector<HTMLButtonElement>(".remove")!;
      if (options.inUse(url)) {
        remove.disabled = true;
        remove.textContent = "In use";
        remove.title = "Remove this track from scenes and stop playback before deleting.";
      }
      remove.onclick = () => {
        if (confirm("Delete this audio file? Other libraries and backups may still use it.")) {
          void run(() => api("music/" + song.id, "DELETE"));
        }
      };
      list.append(row);
    }
  }

  async function refresh() {
    data = await api<Catalog>("music");
    const folders = [...new Set(data.items.map(item => item.folder).filter(Boolean))].sort();
    const previous = filter.value;
    filter.replaceChildren(new Option("All folders", ""), ...folders.map(f => new Option(f, f)));
    if (folders.includes(previous)) filter.value = previous;
    get("datalist").replaceChildren(...folders.map(f => new Option(f, f)));
    status.textContent = `Local R2 · ${data.items.length}/${data.limits.count} files · ${sizeLabel(data.used)} of ${sizeLabel(data.limits.total)} · Files persist after closing.`;
    catalog.hidden = false;
    render();
  }

  async function run(task: () => Promise<unknown>) {
    if (busy) return;
    busy = close.disabled = catalog.inert = true;
    try { await task(); await refresh(); }
    catch (error) { status.textContent = message(error); }
    finally { busy = close.disabled = catalog.inert = false; }
  }

  function add(files: File[]) {
    if (busy || !files.length) return;
    queue.replaceChildren();
    filter.value = "";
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
          if (!file.size || file.size > data.limits.file) throw new Error("Choose a non-empty file up to 25 MiB.");
          const duplicate = await upload(file, destination.value, progress);
          result.textContent = duplicate ? "Already in library" : "Uploaded";
        } catch (error) { result.textContent = message(error); result.className = "failed"; }
      }
    });
  }

  filter.onchange = () => { destination.value = filter.value; render(); };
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
      const session = await api<{owner: boolean}>("session");
      if (options.manager && !session.owner) throw new Error("Owner access required.");
      access.hidden = true;
      if (login) options.authorized();
      if (options.manager) await refresh();
      else status.textContent = "Connected. Enable audio to hear uploaded tracks.";
    } catch (error) {
      access.hidden = false;
      status.textContent = message(error) + " Use the " + (options.manager ? "owner" : "listener") + " code from the local server’s access file.";
      code.focus();
    } finally { button.disabled = false; }
  }
  get(".access button").onclick = () => void connect(true);
  code.onkeydown = event => { if (event.key === "Enter") get(".access button").click(); };
  void connect();
}
