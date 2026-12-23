import { error, json, limits, metadata, readAudio } from "./music-api.mjs";

const caps = {
  library: limits,
  user: { total: 500 * 1024 ** 2, count: 200 },
  installation: { total: 1024 ** 3, count: 400 },
};

export class CloudCatalog {
  constructor(storage, env) {
    this.storage = storage;
    this.sql = storage.sql;
    this.bucket = env.AUDIO;
    // Optional smaller byte budgets for private installations and local tests.
    this.budgets = Object.entries(caps).map(([scope, cap]) => {
      const total = Number(env["BARD_BYTES_" + scope.toUpperCase()] ?? cap.total);
      if (!Number.isSafeInteger(total) || total <= 0 || total > cap.total) throw new Error("Invalid storage budget");
      return { scope, ...cap, total };
    });
    this.sql.exec(`CREATE TABLE IF NOT EXISTS files (
      library TEXT NOT NULL, id TEXT NOT NULL, user TEXT NOT NULL, objectKey TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL, folder TEXT NOT NULL, format TEXT NOT NULL, size INTEGER NOT NULL,
      addedAt INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(library,id)
    )`);
  }

  lookup(library, id) {
    return this.sql.exec("SELECT objectKey FROM files WHERE library=? AND id=? AND ready=1", library, id).toArray()[0];
  }

  usage(account) {
    return this.budgets.map(cap => {
      const select = "SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS used FROM files";
      const result = cap.scope === "installation" ? this.sql.exec(select)
        : this.sql.exec(select + " WHERE " + cap.scope + "=?", account[cap.scope]);
      return { ...cap, ...result.one() };
    });
  }

  list(account) {
    const items = this.sql.exec(`SELECT id,name,folder,format,size,addedAt FROM files
      WHERE library=? AND ready=1 ORDER BY addedAt`, account.library).toArray();
    const usage = this.usage(account);
    const { used, total, n, count } = usage[0];
    return {
      items, used, limits: { ...limits, total, count }, reserved: n - items.length,
      warning: usage.some(b => b.n >= b.count * 0.8 || b.used >= b.total * 0.8),
    };
  }

  reserve(account, audio, fields) {
    const { library, user } = account;
    const { id, format, data } = audio;
    return this.storage.transactionSync(() => {
      const existing = this.sql.exec("SELECT ready,objectKey FROM files WHERE library=? AND id=?", library, id).toArray()[0];
      if (existing) return existing;
      if (this.usage(account).some(b => b.n >= b.count || b.used + data.length > b.total)) return null;
      const objectKey = `libraries/${library}/${id}/${crypto.randomUUID()}`;
      this.sql.exec(`INSERT INTO files (library,id,user,objectKey,name,folder,format,size,addedAt)
        VALUES (?,?,?,?,?,?,?,?,?)`, library, id, user, objectKey, fields.name, fields.folder, format, data.length, Date.now());
      return { objectKey, ready: 0 };
    });
  }

  async mutate(request, account, id) {
    // Limit simultaneous body buffers in the isolate. SQLite, not this flag, enforces quotas.
    if (this.writing) return error(409, "Library busy. Try again.");
    this.writing = true;
    try {
      const { library } = account;
      if (id && request.method === "DELETE") {
        const row = this.sql.exec("SELECT objectKey FROM files WHERE library=? AND id=?", library, id).toArray()[0];
        if (!row) return error(404, "Track not found.");
        await this.bucket.delete(row.objectKey);
        this.sql.exec("DELETE FROM files WHERE objectKey=?", row.objectKey);
        return json({ deleted: true });
      }
      const fields = metadata(request);
      if (!fields) return error(400, "Check the name and folder.");
      if (id && request.method === "PATCH") {
        const row = this.lookup(library, id);
        if (!row) return error(404, "Track not found.");
        this.sql.exec("UPDATE files SET name=?,folder=? WHERE objectKey=?", fields.name, fields.folder, row.objectKey);
        return json({ updated: true });
      }
      if (id || request.method !== "POST") return error(405, "Unsupported method.");
      const audio = await readAudio(request);
      if (audio instanceof Response) return audio;
      const row = this.reserve(account, audio, fields);
      if (!row) return error(409, "Music library quota reached.");
      if (row.ready) return json({ id: audio.id, duplicate: true });
      // Keep pending bytes charged if R2 fails or its result is uncertain.
      // Retrying the same content reuses the reservation and object key.
      await this.bucket.put(row.objectKey, audio.data, { httpMetadata: { contentType: audio.contentType } });
      this.sql.exec("UPDATE files SET ready=1 WHERE objectKey=?", row.objectKey);
      return json({ id: audio.id }, 201);
    } finally { this.writing = false; }
  }
}
