// Builds data/awards.json, the permanent record behind the wall.
//
// Rules (merge-only):
//   softcore  (bronze)  = beaten or completed in softcore, treated as the same thing
//   beaten_hc (silver)  = beaten in hardcore
//   mastered_hc (gold)  = mastered in hardcore
// A game's tier can go UP (softcore -> beaten_hc -> mastered_hc) but never down.
// So a softcore completion on RA can never overwrite a hardcore beat that is on record here.
//
// Local use:  RA_API_KEY=your_key node fetch-ra.mjs     (Node 18+)
// Force a re-check of every softcore completion:  RECHECK=1 RA_API_KEY=... node fetch-ra.mjs
import { readFile, writeFile, mkdir } from "node:fs/promises";

const KEY = process.env.RA_API_KEY;
if (!KEY) {
  console.error("Set the RA_API_KEY environment variable.");
  process.exit(1);
}
const RECHECK = ["1", "true"].includes(process.env.RECHECK ?? "");

const cfg = JSON.parse(await readFile("config.json", "utf8"));
const USER = cfg.user; // profile being tracked
const API_USER = cfg.apiUser ?? cfg.user; // account that owns the API key
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(endpoint, params, attempt = 1) {
  const qs = new URLSearchParams({ z: API_USER, y: KEY, ...params });
  const res = await fetch(`https://retroachievements.org/API/${endpoint}.php?${qs}`);
  if (res.status === 429 && attempt < 4) {
    await sleep(2000 * attempt);
    return api(endpoint, params, attempt + 1);
  }
  if (!res.ok) throw new Error(`${endpoint}: HTTP ${res.status}`);
  return res.json();
}

const TIERS = ["softcore", "beaten_hc", "mastered_hc"]; // low -> high
const rank = (t) => TIERS.indexOf(t);
const toIso = (s) => {
  if (!s) return null;
  const d = new Date(/[TZ]/.test(s) ? s : s.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const iconUrl = (p) => (!p ? null : p.startsWith("http") ? p : `https://media.retroachievements.org${p}`);

// Load the existing record. Only "file not found" starts fresh; a broken file stops the run,
// so a bad read can never wipe the history.
let state = { user: USER, updated: null, games: {} };
let hadFile = true;
try {
  state = JSON.parse(await readFile("data/awards.json", "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
  hadFile = false;
}
state.games ??= {};
const before = JSON.stringify(state.games);
const log = [];

// 1) What RA reports right now, per game: the best award found.
//    Two sources, so that hiding or showing badges on your profile changes nothing here:
//      - API_GetUserAwards only lists awards that are visible on the profile.
//      - API_GetUserCompletionProgress lists every game you have progress in, with its
//        highest award, whether or not that award is hidden.
const seen = new Map();
function addEvidence(id, tier, when, softcoreCompletion, meta) {
  const ev = seen.get(id) ?? { id, tier, dates: {}, softcoreCompletion: false };
  if (rank(tier) > rank(ev.tier)) ev.tier = tier;
  const key = tier === "mastered_hc" ? "masteredHcAt" : tier === "beaten_hc" ? "beatenHcAt" : "softcoreAt";
  if (when && (!ev.dates[key] || when < ev.dates[key])) ev.dates[key] = when;
  if (softcoreCompletion) ev.softcoreCompletion = true;
  ev.title = meta.title ?? ev.title;
  ev.console = meta.console ?? ev.console;
  ev.icon = iconUrl(meta.icon) ?? ev.icon;
  seen.set(id, ev);
}

// 1a) Visible awards (these carry the exact award dates).
const res = await api("API_GetUserAwards", { u: USER });
for (const a of res.VisibleUserAwards ?? []) {
  const isBeaten = a.AwardType === "Game Beaten";
  const isMastery = a.AwardType === "Mastery/Completion";
  if (!isBeaten && !isMastery) continue;
  const hc = Number(a.AwardDataExtra) === 1;
  const tier = hc ? (isBeaten ? "beaten_hc" : "mastered_hc") : "softcore";
  addEvidence(Number(a.AwardData), tier, toIso(a.AwardedAt), isMastery && !hc, {
    title: a.Title, console: a.ConsoleName, icon: a.ImageIcon,
  });
}
const fromAwards = new Set(seen.keys());

// 1b) Every game with an award, hidden or not. If this call fails, the run continues
//     with the visible awards only and says so in the log.
const KIND = {
  mastered: ["mastered_hc", false],
  completed: ["softcore", true],
  "beaten-hardcore": ["beaten_hc", false],
  "beaten-softcore": ["softcore", false],
};
try {
  let offset = 0, total = Infinity, rows = 0;
  while (offset < total) {
    const page = await api("API_GetUserCompletionProgress", { u: USER, c: 500, o: offset });
    const results = page.Results ?? [];
    total = Number(page.Total ?? results.length);
    for (const r of results) {
      const k = KIND[r.HighestAwardKind];
      if (!k) continue;
      addEvidence(Number(r.GameID), k[0], toIso(r.HighestAwardDate), k[1], {
        title: r.Title, console: r.ConsoleName, icon: r.ImageIcon,
      });
    }
    rows += results.length;
    offset += 500;
    if (!results.length) break;
    await sleep(500);
  }
  const extra = [...seen.keys()].filter((id) => !fromAwards.has(id)).length;
  log.push(`INFO       completion list: ${rows} games checked, ${extra} award(s) not visible on the profile`);
} catch (e) {
  log.push(`WARNING    completion list unavailable (${e.message}); using visible awards only`);
}

// 2) Merge into the record. Tiers only go up.
for (const ev of seen.values()) {
  const old = state.games[ev.id];
  const g = old ?? { id: ev.id, tier: ev.tier, dates: {}, hcChecked: false };
  g.title = ev.title ?? g.title ?? `Game ${ev.id}`;
  g.console = ev.console ?? g.console ?? null;
  g.icon = ev.icon ?? g.icon ?? null;
  for (const [k, v] of Object.entries(ev.dates)) {
    if (!g.dates[k] || v < g.dates[k]) g.dates[k] = v;
  }
  if (!old) {
    log.push(`NEW        [${ev.tier}] ${g.title}`);
  } else if (rank(ev.tier) > rank(old.tier)) {
    log.push(`UPGRADED   ${old.tier} -> ${ev.tier}  ${g.title}`);
    g.tier = ev.tier;
  } else if (rank(ev.tier) < rank(old.tier)) {
    log.push(`KEPT       [${old.tier}] RA now shows [${ev.tier}]  ${g.title}`);
  }
  g.raTier = ev.tier; // what RA shows now; the wall marks games where this is lower than tier
  g.softcoreCompletion = ev.softcoreCompletion;
  state.games[ev.id] = g;
}

// 3) A softcore completion can hide a hardcore beat that RA no longer shows.
//    Recover it from the achievements: every progression achievement unlocked in hardcore,
//    plus at least one win condition if the set has any.
function hcBeatenDate(info) {
  const ach = Object.values(info.Achievements ?? {});
  const prog = ach.filter((a) => a.type === "progression");
  const win = ach.filter((a) => a.type === "win_condition");
  if (!prog.length && !win.length) return null; // set has no beaten tags
  if (!prog.every((a) => a.DateEarnedHardcore)) return null;
  const wins = win.filter((a) => a.DateEarnedHardcore);
  if (win.length && !wins.length) return null;
  const stamps = prog.map((a) => toIso(a.DateEarnedHardcore));
  if (win.length) stamps.push(wins.map((a) => toIso(a.DateEarnedHardcore)).sort()[0]);
  return stamps.filter(Boolean).sort().at(-1) ?? null;
}

for (const g of Object.values(state.games)) {
  if (rank(g.tier) >= rank("beaten_hc")) continue; // already silver or gold
  if (!g.softcoreCompletion) continue;
  if (g.hcChecked && !RECHECK) continue;
  const info = await api("API_GetGameInfoAndUserProgress", { g: g.id, u: USER });
  await sleep(500);
  g.hcChecked = true;
  const when = hcBeatenDate(info);
  if (when) {
    g.tier = "beaten_hc";
    g.dates.beatenHcAt = when;
    log.push(`RECOVERED  softcore -> beaten_hc (hardcore unlocks found)  ${g.title}`);
  }
}

// 4) Save only when something changed, so the bot doesn't commit every 6 hours for nothing.
const after = JSON.stringify(state.games);
if (hadFile && before === after) {
  console.log("No changes.");
} else {
  state.user = USER;
  state.updated = new Date().toISOString();
  await mkdir("data", { recursive: true });
  await writeFile("data/awards.json", JSON.stringify(state, null, 2) + "\n");
}
for (const line of log) console.log(line);
const count = (t) => Object.values(state.games).filter((g) => g.tier === t).length;
console.log(`Total ${Object.keys(state.games).length}: gold ${count("mastered_hc")}, silver ${count("beaten_hc")}, bronze ${count("softcore")}`);
