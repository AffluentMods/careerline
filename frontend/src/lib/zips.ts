// SPDX-License-Identifier: Apache-2.0
/** U.S. ZIP codes and the middle of each, from public/zips.txt. Looked up here, so no outside service is asked. */
import { ApiError } from "./api";

export type Point = { lat: number; lon: number };

let loading: Promise<string> | null = null;

function load(): Promise<string> {
  loading ??= fetch("/zips.txt")
    .then(async (r) => {
      const text = r.ok ? await r.text() : "";
      // A missing file comes back as the app's own page, so check what arrived.
      if (!/^\d{5} /.test(text)) throw new Error("not the ZIP code list");
      return text;
    })
    .catch(() => {
      loading = null;
      throw new ApiError(0, "zips_unavailable", "The ZIP code list couldn't be loaded. Try again.");
    });
  return loading;
}

/** The middle of a ZIP code, or null when it isn't in the list. */
export async function findZip(zip: string): Promise<Point | null> {
  const code = /^(\d{5})(-\d{4})?$/.exec(zip.trim())?.[1];
  if (!code) return null;
  const line = new RegExp(`^${code} (\\S+) (\\S+)$`, "m").exec(await load());
  return line ? { lat: Number(line[1]), lon: Number(line[2]) } : null;
}

/** The ZIP code a saved point came from, or null when it was typed as coordinates. */
export async function zipAt({ lat, lon }: Point): Promise<string | null> {
  const text = await load();
  const at = text.indexOf(` ${lat} ${lon}\n`);
  return at < 5 ? null : text.slice(at - 5, at);
}
