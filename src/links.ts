import OBR from "@owlbear-rodeo/sdk";
import { detectSource, SavedLink, savedUrl, shareable } from "./model";
import { language, t } from "./i18n";
import { esc } from "./panel";

export function filterLinks(links: SavedLink[], search: string, folder: string, sort: string) {
  const q = search.trim().toLocaleLowerCase();
  const byName = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
  return links.filter(link => (!folder || folder === link.folder) && link.name.toLocaleLowerCase().includes(q))
    .sort((a, b) => (sort === "date" ? b.addedAt - a.addedAt : sort === "type"
      ? byName.compare(t(detectSource(a.url)), t(detectSource(b.url))) : 0) || byName.compare(a.name, b.name));
}

function modal(title: string, content: string) {
  const dialog = document.createElement("dialog");
  dialog.className = "wide saved-dialog";
  dialog.innerHTML = `<form method="dialog"><div class="dialog-head"><h2>${esc(title)}</h2>
    <button class="dialog-x" type="button" aria-label="${t("Close")}">×</button></div>${content}</form>`;
  dialog.querySelector("button")!.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

const original = (link: SavedLink) => `<a class="original" href="${esc(link.url)}" target="_blank"
  rel="noopener noreferrer" title="${t("Open original")}" aria-label="${t("Open original")}">↗</a>`;

export function embedUrl(value: string) {
  const canonical = savedUrl(value);
  if (!canonical || detectSource(canonical) !== "YouTube") return null;
  return "https://www.youtube-nocookie.com/embed/" + new URL(canonical).searchParams.get("v");
}

// Independent of the room, with YouTube's own controls. No player API or autoplay.
function youtube(link: SavedLink, preview: boolean) {
  const src = embedUrl(link.url);
  if (!src || document.hidden) return;
  const dialog = modal("YouTube", `<div class="video-slot"></div><div class="video-note">
    ${t("Local video only. If playback is unavailable, open the original.")} ${original(link)}</div>`);
  const slot = dialog.querySelector<HTMLElement>(".video-slot")!;
  const close = () => { slot.replaceChildren(); dialog.close(); };
  const visibility = () => { if (document.hidden) close(); };
  const fits = () => slot.clientWidth >= 356 && slot.clientHeight >= 200
    && slot.getBoundingClientRect().bottom <= innerHeight && slot.getBoundingClientRect().top >= 0;
  if (!fits()) {
    slot.className = "video-note";
    slot.textContent = t("Enlarge the panel to show the video.");
    return;
  }
  const frame = document.createElement("iframe");
  frame.title = "YouTube · " + link.name;
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.src = src;
  slot.append(frame);
  const observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.intersectionRatio < 0.98)) close();
  }, { threshold: 0.98 });
  observer.observe(frame);
  const size = new ResizeObserver(() => { if (!fits()) close(); });
  size.observe(slot);
  const off = preview ? undefined : OBR.action.onOpenChange(open => { if (!open) close(); });
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", close);
  dialog.addEventListener("close", () => {
    slot.replaceChildren();
    off?.();
    size.disconnect();
    observer.disconnect();
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", close);
  });
}

function edit(links: SavedLink[], update: (links: SavedLink[]) => void, link?: SavedLink) {
  const dialog = modal(t(link ? "Edit link" : "Add link"), `<div class="link-editor">
    <label>URL<input required type="url" maxlength="2048" placeholder="https://" value="${esc(link?.url ?? "")}"></label>
    <small role="status"></small>
    <label>${t("Name")}<input required maxlength="80" value="${esc(link?.name ?? "")}"></label>
    <label>${t("Folder")}<input list="link-folders" maxlength="80" value="${esc(link?.folder ?? "")}"></label>
    <datalist id="link-folders">${folders(links)}</datalist>
    <button class="primary" type="submit">${t("Save")}</button></div>`);
  const [url, name, folder] = dialog.querySelectorAll("input");
  const hint = dialog.querySelector("small")!;
  const detect = () => {
    const value = savedUrl(url.value.trim());
    hint.textContent = value ? t(detectSource(value)) + (shareable(value) ? "" : " · " + t("Outside the mix"))
      : t("Enter a public HTTPS link without access keys.");
  };
  url.oninput = detect;
  detect();
  dialog.querySelector("form")!.onsubmit = event => {
    event.preventDefault();
    const value = savedUrl(url.value.trim());
    if (!value) return detect();
    if (!name.value.trim()) { hint.textContent = t("Enter a track name."); return; }
    if (links.some(other => other !== link && other.url === value)) {
      hint.textContent = t("Link already saved.");
      return;
    }
    const item = { id: link?.id ?? crypto.randomUUID(), addedAt: link?.addedAt ?? Date.now(),
      name: name.value.trim(), folder: folder.value.trim(), url: value };
    dialog.close();
    update(link ? links.map(other => other === link ? item : other) : [...links, item]);
  };
  url.focus();
}

function folders(links: SavedLink[]) {
  return [...new Set(links.map(item => item.folder).filter(Boolean))].sort()
    .map(folder => `<option value="${esc(folder)}">${esc(folder)}</option>`).join("");
}

type Actions = {
  files: () => void;
  pick: (url: string, name: string) => void;
  manage?: { update: (links: SavedLink[]) => void; play: (url: string, name: string) => void; preview: boolean };
};

export function linkPicker(links: SavedLink[], actions: Actions) {
  const dialog = modal(t("Music library"), '<section class="saved"></section>');
  const close = () => { dialog.close(); dialog.remove(); };
  showLinks(dialog.querySelector("section")!, links.filter(item => shareable(item.url)), {
    files: () => { close(); actions.files(); },
    pick: (url, name) => { close(); actions.pick(url, name); },
  });
  dialog.querySelector("form")!.onsubmit = event => event.preventDefault();
}

export function showLinks(root: HTMLElement, links: SavedLink[], { files, pick, manage }: Actions) {
  root.innerHTML = `<div class="link-head"><strong>${t("Saved links")}</strong>
    <button type="button" class="secondary files">${t("Audio files")}</button>
    ${manage ? `<button type="button" class="primary add">＋ ${t("Add link")}</button>` : ""}</div>
    <div class="link-tools">
    <input type="search" placeholder="${t("Search tracks")}" aria-label="${t("Search tracks")}">
    <select aria-label="${t("Folder")}"><option value="">${t("All folders")}</option>${folders(links)}</select>
    <select aria-label="${t("Sort by")}"><option value="name">${t("Name")}</option>
    <option value="date">${t("Date added")}</option><option value="type">${t("Source")}</option></select>
    </div><div class="link-results"></div>`;
  root.querySelector<HTMLButtonElement>(".files")!.onclick = files;
  if (manage) root.querySelector<HTMLButtonElement>(".add")!.onclick = () => edit(links, manage.update);
  const search = root.querySelector("input")!;
  const [folder, sort] = root.querySelectorAll("select");
  const results = root.querySelector<HTMLElement>(".link-results")!;
  function draw() {
    const items = filterLinks(links, search.value, folder.value, sort.value);
    results.innerHTML = items.map(item => {
      const source = detectSource(item.url);
      const audio = shareable(item.url);
      const label = t(source) + (item.folder ? " · " + item.folder : "") + (audio ? "" : " · " + t("Outside the mix"));
      return `<article class="link-row"><div><strong>${esc(item.name)}</strong><small>${esc(label)}</small></div>
        ${audio ? `<button type="button" class="pick" title="${t(manage ? "New scene" : "Use track")}">${manage ? "＋♫" : t("Use track")}</button>` : ""}
        ${manage ? `${audio || source === "YouTube" ? `<button class="launch" title="${t(audio ? "Play for everyone" : "Watch locally")}">▶</button>` : ""}
          ${original(item)}<button class="edit" title="${t("Edit")}">✎</button><button class="delete" title="${t("Delete")}">×</button>` : ""}
        ${source === "Suno" ? `<small class="link-note">${t("Open in Suno or upload an authorized audio copy.")}</small>` : ""}</article>`;
    }).join("") || `<p>${t(links.length ? "No matches." : "No saved links yet.")}</p>`;
    results.querySelectorAll("article").forEach((row, i) => {
      const item = items[i];
      const button = (selector: string) => row.querySelector<HTMLButtonElement>(selector);
      button(".pick")?.addEventListener("click", () => pick(item.url, item.name));
      if (!manage) return;
      button(".launch")?.addEventListener("click", () => shareable(item.url)
        ? manage.play(item.url, item.name) : youtube(item, manage.preview));
      button(".edit")!.onclick = () => edit(links, manage.update, item);
      button(".delete")!.onclick = () => {
        if (confirm(t("Delete this saved link? Existing tracks will be kept."))) manage.update(links.filter(other => other !== item));
      };
    });
  }
  search.oninput = folder.onchange = sort.onchange = draw;
  draw();
}
