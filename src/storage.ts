import { LIBRARY_KEY, Library, starterLibrary, validLibrary } from "./model";

const STORE_NAME = "library";
const KEY = "main";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LIBRARY_KEY, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadLibrary(initialFolder?: string): Promise<Library> {
  try {
    const db = await openDb();
    const value = await new Promise<unknown>((resolve, reject) => {
      const request = db.transaction(STORE_NAME).objectStore(STORE_NAME).get(KEY);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return validLibrary(value) ? value : starterLibrary(initialFolder);
  } catch {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? "null");
      if (validLibrary(value)) return value;
    } catch { /* Storage may be blocked inside the extension iframe. */ }
    return starterLibrary(initialFolder);
  }
}

export async function saveLibrary(library: Library): Promise<void> {
  let backup = false;
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(library));
    backup = true;
  } catch { /* IndexedDB may still be available. */ }
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
        transaction.objectStore(STORE_NAME).put(library, KEY);
      });
    } finally { db.close(); }
  } catch (error) {
    if (!backup) throw error;
  }
}
