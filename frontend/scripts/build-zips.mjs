// SPDX-License-Identifier: Apache-2.0
// Builds public/zips.txt ("98188 47.447 -122.274" per line) from the U.S. Census Bureau's
// ZIP Code Tabulation Areas gazetteer, which is public domain. Download and unzip the national file from
// https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html, then run:
//   node scripts/build-zips.mjs path/to/2025_Gaz_zcta_national.txt
import { readFileSync, writeFileSync } from "node:fs";

const [header, ...rows] = readFileSync(process.argv[2], "utf8").trim().split(/\r?\n/);
const names = header.split("|").map((n) => n.trim());
const [zip, lat, lon] = ["GEOID", "INTPTLAT", "INTPTLONG"].map((n) => names.indexOf(n));
if (zip < 0 || lat < 0 || lon < 0) throw new Error("This isn't a gazetteer file with GEOID, INTPTLAT and INTPTLONG.");

// Three decimals is about 100 yards, plenty for the middle of a ZIP code.
const short = (v) => String(Number(Number(v).toFixed(3)));
const lines = rows.map((row) => {
  const cells = row.split("|").map((c) => c.trim());
  if (!/^\d{5}$/.test(cells[zip])) throw new Error(`Unexpected row: ${row}`);
  return `${cells[zip]} ${short(cells[lat])} ${short(cells[lon])}`;
});
const places = new Set(lines.map((l) => l.slice(6)));
writeFileSync(new URL("../public/zips.txt", import.meta.url), lines.join("\n") + "\n");
console.log(`${lines.length} ZIP codes, ${lines.length - places.size} sharing a point with another`);
