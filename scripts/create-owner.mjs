import { randomBytes, createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";

const [user = "owner", library = "friends"] = process.argv.slice(2);
if (![user, library].every(value => /^[a-z0-9_-]{1,40}$/.test(value)))
  throw new Error("Use 1–40 letters a-z, digits, _ or - per identifier.");
const path = relative(process.cwd(), tmpdir());
if (!isAbsolute(path) && !path.startsWith("..")) throw new Error("Choose a temporary directory outside the project.");
const folder = await mkdtemp(join(tmpdir(), "bard-private-"));
const code = randomBytes(32).toString("hex");
const digest = createHash("sha256").update(code).digest("hex");
const options = { mode: 0o600, flag: "wx" };
await writeFile(join(folder, "owner.txt"), code, options);
const BARD_OWNERS = JSON.stringify([{ user, library, digest }]);
await writeFile(join(folder, "BARD_OWNERS.json"), JSON.stringify({ BARD_OWNERS }), options);
console.log("Private files (move to secure storage, then remove temporary copies):", folder);
