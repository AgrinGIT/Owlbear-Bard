import assets from "./worker.mjs";
import { error, json, stream } from "./music-api.mjs";
import { CloudCatalog } from "./cloud-catalog.mjs";

const day = 86400;
const lifetime = 30 * day;
const renewalWindow = 3 * lifetime;
const cookie = "__Host-bard_session";
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hash = async value => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const valid = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const unavailable = () => error(503, "Cloud service unavailable.");
function slowDown() {
  const response = error(429, "Too many requests. Wait a minute.");
  response.headers.set("Retry-After", "60");
  return response;
}

function owners(secret) {
  const list = JSON.parse(secret);
  const slug = value => typeof value === "string" && /^[a-z0-9_-]{1,40}$/.test(value);
  if (!Array.isArray(list) || !list.length || list.length > 16 ||
      !list.every(item => slug(item.user) && slug(item.library) && valid(item.digest)) ||
      new Set(list.map(item => item.digest)).size !== list.length ||
      new Set(list.map(item => item.library)).size !== list.length) throw new Error("Invalid owner configuration");
  return list.map(item => ({ ...item, principal: [item.user, item.library, item.digest].join(":") }));
}

function withCookie(response, token, maxAge) {
  response.headers.set("Set-Cookie", `${cookie}=${token}; Secure; HttpOnly; Path=/; SameSite=None; Partitioned; Max-Age=${maxAge}`);
  return response;
}

function sessionResponse(token, owner) {
  // A listener cookie can outlive its grant so the owner can extend access while the
  // listener is offline. Both server deadlines are authoritative on every request.
  return withCookie(json({ cloud: true, owner }), token, !token ? 0 : owner ? lifetime : renewalWindow);
}

function permits(allowed, objectKey) {
  return allowed === "library" || (Array.isArray(allowed) && allowed.includes(objectKey));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return assets.fetch(request, env);
    const origin = request.headers.get("Origin");
    const read = ["GET", "HEAD"].includes(request.method);
    if (url.protocol !== "https:" || (origin && origin !== url.origin) ||
        request.headers.get("Sec-Fetch-Site") === "cross-site" ||
        (!read && (origin !== url.origin || request.headers.get("X-Bard") !== "1"))) return error(403, "Invalid origin.");
    try {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if (!(await env.BURST.limit({ key: ip })).success) return slowDown();
      return await env.CONTROL.get(env.CONTROL.idFromName("bard-v1")).fetch(request);
    } catch { return unavailable(); }
  },
};

// One coordinator for all libraries of this installation. Never shard by client input.
export class BardControl {
  constructor(ctx, env) {
    this.env = env;
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.catalog = new CloudCatalog(ctx.storage, env);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY, principal TEXT NOT NULL, invitation TEXT, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS grants (
        id TEXT PRIMARY KEY, principal TEXT NOT NULL, digest TEXT UNIQUE, label TEXT NOT NULL,
        allowed TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rates (scope TEXT PRIMARY KEY, minute INTEGER, hits INTEGER);
    `);
  }

  // Fixed windows persist across eviction. Only bounded keys reach this table.
  allow(scope, ceiling) {
    const minute = Math.floor(Date.now() / 60000);
    return this.sql.exec(`INSERT INTO rates VALUES (?, ?, 1)
      ON CONFLICT(scope) DO UPDATE SET minute=excluded.minute,
      hits=CASE WHEN minute=excluded.minute THEN hits+1 ELSE 1 END RETURNING hits`, scope, minute).one().hits <= ceiling;
  }

  async login(request, list) {
    if (!this.allow("login", 30)) return slowDown();
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (!this.allow("login:" + (await hash(ip)).slice(0, 4), 8)) return slowDown();
    const code = request.headers.get("X-Code");
    if (!valid(code)) return error(401, "Invalid access code.");
    const digest = await hash(code);
    const token = random();
    const key = await hash(token);
    // No await between checking and consuming a one-time invitation.
    const now = Math.floor(Date.now() / 1000);
    this.sql.exec("DELETE FROM sessions WHERE expires <= ?", now);
    this.sql.exec("DELETE FROM grants WHERE expires <= ?", now);
    const grant = this.sql.exec("SELECT id,principal FROM grants WHERE digest=?", digest).toArray()[0];
    const account = list.find(item => grant ? item.principal === grant.principal : item.digest === digest);
    if (!account) return error(401, "Invalid access code.");
    if (!grant) this.sql.exec(`DELETE FROM sessions WHERE token IN
      (SELECT token FROM sessions WHERE principal=? AND invitation IS NULL ORDER BY expires DESC LIMIT -1 OFFSET 15)`, account.principal);
    if (grant) this.sql.exec("UPDATE grants SET digest=NULL, expires=? WHERE id=?", now + lifetime, grant.id);
    this.sql.exec("INSERT INTO sessions VALUES (?,?,?,?)", key, account.principal, grant?.id ?? null, now + lifetime);
    return sessionResponse(token, !grant);
  }

  access(request, library) {
    const scope = request.headers.get("X-Access") ?? (request.method === "POST" ? "selected" : "");
    const files = request.headers.get("X-Files");
    if (scope === "library" && files === null) return "library";
    const ids = [...new Set((files || "").split(","))];
    if (scope !== "selected" || ids.length > 100 || !ids.every(valid))
      return error(400, "Select tracks and name the invitation.");
    const allowed = ids.map(file => this.catalog.lookup(library, file)?.objectKey);
    if (allowed.some(key => !key)) return error(404, "Track not found.");
    return allowed;
  }

  extend(request, principal, id, now) {
    const expected = Number(request.headers.get("X-Expires"));
    if (!Number.isSafeInteger(expected) || expected <= 0) return error(400, "Invalid request.");
    return this.storage.transactionSync(() => {
      const active = this.sql.exec(`SELECT g.expires FROM grants g JOIN sessions s
        ON s.invitation=g.id AND s.principal=g.principal AND s.expires=g.expires
        WHERE g.id=? AND g.principal=? AND g.digest IS NULL AND g.expires>?`, id, principal, now).toArray()[0];
      if (!active) return error(404, "Active session not found.");
      if (active.expires !== expected) return error(409, "Session changed. Refresh listener access.");
      const expires = expected + lifetime;
      if (expires > now + renewalWindow) return error(409, "Access cannot exceed 90 days from today.");
      this.sql.exec("UPDATE sessions SET expires=? WHERE invitation=? AND principal=?", expires, id, principal);
      this.sql.exec("UPDATE grants SET expires=? WHERE id=? AND principal=?", expires, id, principal);
      return json({ expires });
    });
  }

  invitations(request, account, id, now) {
    const principal = account.principal;
    if (id && request.method === "DELETE") {
      const removed = this.sql.exec("DELETE FROM grants WHERE id=? AND principal=?", id, principal);
      if (!removed.rowsWritten) return error(404, "Unknown endpoint.");
      this.sql.exec("DELETE FROM sessions WHERE invitation=?", id);
      return json({ deleted: true });
    }
    if (id && request.method === "PATCH") {
      const allowed = this.access(request, account.library);
      if (allowed instanceof Response) return allowed;
      const changed = this.sql.exec(`UPDATE grants SET allowed=? WHERE id=? AND principal=? AND expires>?`,
        JSON.stringify(allowed), id, principal, now);
      return changed.rowsWritten ? json({ updated: true }) : error(404, "Invitation not found.");
    }
    if (id) return error(405, "Unsupported method.");
    this.sql.exec("DELETE FROM grants WHERE expires <= ?", now);
    if (request.method === "GET") {
      const files = this.sql.exec("SELECT id,objectKey FROM files WHERE library=? AND ready=1", account.library).toArray();
      const rows = this.sql.exec(`SELECT id,label,expires,allowed,digest IS NULL AS claimed
        FROM grants WHERE principal=?`, principal).toArray();
      return json(rows.map(({ allowed, ...row }) => {
        // Legacy grants contain an array of immutable object keys. Never return keys to the client.
        const rule = JSON.parse(allowed);
        if (rule === "library") return { ...row, scope: "library", files: [] };
        return { ...row, scope: "selected", files: files.filter(f => permits(rule, f.objectKey)).map(f => f.id) };
      }));
    }
    if (request.method !== "POST") return error(405, "Unsupported method.");
    const label = metadataLabel(request);
    if (!label) return error(400, "Select tracks and name the invitation.");
    const allowed = this.access(request, account.library);
    if (allowed instanceof Response) return allowed;
    const code = random();
    return this.issue(code, principal, label, allowed, now);
  }

  async issue(code, principal, label, allowed, now) {
    const digest = await hash(code);
    if (this.sql.exec("SELECT COUNT(*) AS n FROM grants WHERE principal=?", principal).one().n >= 32)
      return error(409, "Revoke an invitation first.");
    this.sql.exec("INSERT INTO grants VALUES (?,?,?,?,?,?)",
      crypto.randomUUID(), principal, digest, label, JSON.stringify(allowed), now + day);
    return json({ code }, 201);
  }

  async fetch(request) {
    try {
      const list = owners(this.env.BARD_OWNERS);
      const path = new URL(request.url).pathname;
      const method = request.method;
      const read = method === "GET" || method === "HEAD";
      const token = /(?:^|; *)__Host-bard_session=([^;]+)/.exec(request.headers.get("Cookie") || "")?.[1];
      const key = valid(token) ? await hash(token) : null;
      const now = Math.floor(Date.now() / 1000);
      if (path === "/api/session" && method === "DELETE") {
        if (key) {
          const removed = this.sql.exec("DELETE FROM sessions WHERE token=? RETURNING invitation", key).toArray()[0];
          if (removed?.invitation) this.sql.exec("DELETE FROM grants WHERE id=?", removed.invitation);
        }
        return sessionResponse("", false);
      }
      if (path === "/api/session" && method === "POST") return await this.login(request, list);
      const session = key && this.sql.exec("SELECT * FROM sessions WHERE token=? AND expires>?", key, now).toArray()[0];
      const account = session && list.find(item => item.principal === session.principal);
      if (!account) return json({ cloud: true, error: "Access code required." }, 401);
      const owner = !session.invitation;
      const grant = !owner && this.sql.exec("SELECT allowed FROM grants WHERE id=? AND principal=? AND digest IS NULL AND expires>?",
        session.invitation, account.principal, now).toArray()[0];
      if (!owner && !grant) return error(401, "Access code required.");
      if (path === "/api/session" && read) return owner ? json({ owner, cloud: true }) : sessionResponse(token, false);
      const route = /^\/api\/music(?:\/([a-f0-9]{64}))?$/.exec(path);
      const id = route?.[1];
      if (read && id) {
        const track = this.catalog.lookup(account.library, id);
        if (!track || (!owner && !permits(JSON.parse(grant.allowed), track.objectKey))) return error(404, "Track not found.");
        const response = await stream(request, this.env.AUDIO, track.objectKey);
        return !owner && response.ok ? withCookie(response, token, renewalWindow) : response;
      }
      if (!owner) return error(403, "Owner access required.");
      const extension = /^\/api\/invites\/([a-f0-9-]{36})\/extend$/.exec(path);
      if (extension && method === "POST") return this.extend(request, account.principal, extension[1], now);
      const invite = /^\/api\/invites(?:\/([a-f0-9-]{36}))?$/.exec(path);
      if (invite) return await this.invitations(request, account, invite[1], now);
      if (!route) return error(404, "Unknown endpoint.");
      if (read) return json(this.catalog.list(account));
      if (method === "POST" && !this.allow("upload:" + account.user, 24)) return slowDown();
      return await this.catalog.mutate(request, account, id);
    } catch { return unavailable(); }
  }
}

function metadataLabel(request) {
  try {
    const label = decodeURIComponent(request.headers.get("X-Label") || "").trim();
    return label.length <= 40 && !/[\x00-\x1f\x7f]/.test(label) ? label : "";
  } catch { return ""; }
}
