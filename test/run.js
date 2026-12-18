// Live test harness: node test/run.js [provider...]
// TMDB is mocked unless NAMA_TMDB_KEY is set (the site scraping is always live).
const path = require("path");

const CASES = [
  // Naruto: TMDB has 1 season of 220, the sites split it into 5 (absolute fallback).
  { label: "Naruto S01E001", id: "46260", type: "tv", s: 1, e: 1, only: ["animesalt", "watchanimeworld", "multimovies"] },
  { label: "Naruto S01E058", id: "46260", type: "tv", s: 1, e: 58, only: ["animesalt", "watchanimeworld", "multimovies"] },
  { label: "Demon Slayer: Infinity Castle", id: "1311031", type: "movie", only: ["animesalt", "watchanimeworld", "multimovies"] },
  { label: "Your Name", id: "372058", type: "movie", only: ["animesalt", "watchanimeworld", "multimovies"] },
  // Korean drama with Indian dubs; TMDB's "Dead-End Job" is "Dead End Job" on MultiMovies.
  { label: "Dead-End Job S01E01", id: "289517", type: "tv", s: 1, e: 1, only: ["multimovies"] },
  { label: "Sacred Jewel S01E02", id: "258862", type: "tv", s: 1, e: 2, only: ["prmovies"] },
  { label: "Bridge of Spies", id: "296098", type: "movie", only: ["prmovies", "123moviesfree", "m2box"] },
  { label: "OMG 2", id: "867591", type: "movie", only: ["123moviesfree", "m2box"] },
  { label: "Ramayana: Rise of a Legend", id: "656908", type: "movie", only: ["play4u"] },
  { label: "Panchayat S01E01", id: "101352", type: "tv", s: 1, e: 1, only: ["123moviesfree", "m2box", "play4u"] },
  { label: "The Godfather", id: "238", type: "movie", only: ["movi47"] },
  { label: "Person of Interest S01E01", id: "1411", type: "tv", s: 1, e: 1, only: ["movi47"] },
  { label: "Anupamaa (2026-12-14)", id: "116479", type: "tv", s: 1, e: 1, only: ["desiserials"] },
];

const MOCK = {
  "/tv/46260": { id: 46260, original_language: "ja", name: "Naruto", original_name: "ナルト", first_air_date: "2002-10-03", seasons: [{ season_number: 1, episode_count: 220 }] },
  "/movie/1311031": { id: 1311031, original_language: "ja", title: "Demon Slayer: Kimetsu no Yaiba Infinity Castle", original_title: "劇場版「鬼滅の刃」無限城編 第一章 猗窩座再来", release_date: "2025-07-18" },
  "/tv/289517": { id: 289517, original_language: "ko", name: "Dead-End Job", original_name: "꿀알바", first_air_date: "2026-01-01", poster_path: "/vrDDqk9PAkIs0PQAbW5G0yhPVS3.jpg", seasons: [{ season_number: 1, episode_count: 12 }] },
  "/movie/372058": { id: 372058, original_language: "ja", title: "Your Name.", original_title: "君の名は。", release_date: "2016-08-26", poster_path: "/q719jXXEzOoYaps6babgKnONONX.jpg" },
  "/tv/258862": { id: 258862, original_language: "ko", name: "Sacred Jewel", original_name: "신의 구슬", first_air_date: "2026-12-05", seasons: [{ season_number: 1, episode_count: 12 }] },
  "/movie/296098": { id: 296098, original_language: "en", title: "Bridge of Spies", original_title: "Bridge of Spies", release_date: "2015-10-15" },
  "/movie/867591": { id: 867591, original_language: "hi", title: "OMG 2", original_title: "OMG 2", release_date: "2023-08-11" },
  "/movie/656908": { id: 656908, original_language: "hi", title: "Ramayana: Rise of a Legend", original_title: "रामायणम्", release_date: "2026-11-05" },
  "/movie/656908/external_ids": { id: 656908, imdb_id: "tt27988879" },
  "/tv/101352": { id: 101352, original_language: "hi", name: "Panchayat", original_name: "Panchayat", first_air_date: "2020-04-03", seasons: [{ season_number: 1, episode_count: 8 }] },
  "/tv/101352/external_ids": { id: 101352, imdb_id: "tt12004706" },
  "/tv/116479": { id: 116479, original_language: "hi", name: "Anupamaa", original_name: "अनुपमा", first_air_date: "2020-07-13", seasons: [{ season_number: 1, episode_count: 1 }] },
  "/tv/116479/season/1/episode/1": { name: "Episode 1", air_date: "2026-12-14" },
  "/movie/238": { id: 238, original_language: "en", title: "The Godfather", original_title: "The Godfather", release_date: "1972-03-14" },
  "/tv/1411": { id: 1411, original_language: "en", name: "Person of Interest", original_name: "Person of Interest", first_air_date: "2011-09-22", seasons: [{ season_number: 1, episode_count: 23 }] },
  "/tv/1411/season/1/episode/1": { name: "Pilot", air_date: "2011-09-22" },
};

const realFetch = global.fetch;
if (!process.env.NAMA_TMDB_KEY) {
  global.fetch = (url, opts) => {
    const m = /api\.(?:themoviedb|tmdb)\.org\/3([^?]+)/.exec(url);
    if (!m) return realFetch(url, opts);
    const body = MOCK[m[1]];
    return Promise.resolve({ ok: !!body, status: body ? 200 : 404, text: () => Promise.resolve(JSON.stringify(body || {})) });
  };
}

function decodePlaylist(url) {
  const b64 = url.split("base64,")[1];
  return Buffer.from(b64, "base64").toString("utf8");
}

async function checkStream(st) {
  const problems = [];
  if (st.type === "mp4") {
    const r = await realFetch(st.url, { headers: Object.assign({ Range: "bytes=0-1023" }, st.headers) });
    if (r.status !== 200 && r.status !== 206) problems.push("mp4 HTTP " + r.status);
    return problems;
  }
  if (!st.url.startsWith("data:")) {
    const r = await realFetch(st.url, { headers: st.headers });
    const t = await r.text();
    if (!t.startsWith("#EXTM3U")) problems.push("master is not m3u8");
    return problems;
  }
  const pl = decodePlaylist(st.url);
  const infs = pl.split("\n").filter((l) => l.startsWith("#EXT-X-STREAM-INF"));
  const audios = pl.split("\n").filter((l) => l.includes("TYPE=AUDIO"));
  if (!pl.startsWith("#EXTM3U")) problems.push("no #EXTM3U");
  if (infs.length !== 1) problems.push(infs.length + " STREAM-INF lines");
  if (!infs[0] || !infs[0].includes("x" + parseInt(/^(\d+)p/.exec(st.name)[1]))) problems.push("resolution mismatch");
  // Muxed audio (no AUDIO group on the variant) is fine too.
  if (!audios.length && infs[0] && infs[0].includes("AUDIO=")) problems.push("no audio renditions");
  const uris = pl.split("\n").filter((l) => l && !l.startsWith("#")).concat(audios.slice(0, 1).map((l) => /URI="([^"]+)"/.exec(l)[1]));
  for (const u of uris) {
    if (!/^https?:\/\//.test(u)) { problems.push("relative uri " + u); continue; }
    const r = await realFetch(u, { headers: st.headers });
    const t = await r.text();
    if (!r.ok || !t.startsWith("#EXTM3U")) problems.push("HTTP " + r.status + " for " + u.slice(0, 60));
  }
  return problems;
}

// The card text must stay matchable by Nuvio badge packs (eclipsia-style regexes).
function checkBadges(st) {
  const text = st.name + " " + st.size;
  const problems = [];
  const res = /^(\d+)p/.exec(st.name);
  if (res && !new RegExp("\\b" + res[1] + "p\\b", "i").test(text)) problems.push("no resolution badge text");
  const multi = /^🎧 (.+)$/m.exec(st.size);
  if (multi && !/(?<![^\s\[(_\-.,])(multi)(?=[\s\)\]_.\-,]|$)/i.test(text)) problems.push("no multi badge text");
  return problems;
}

(async () => {
  const providers = process.argv.slice(2).length ? process.argv.slice(2) : ["animesalt", "watchanimeworld", "multimovies", "prmovies", "desiserials", "123moviesfree", "m2box", "play4u", "movi47"];
  let failed = 0;
  for (const p of providers) {
    const { getStreams } = require(path.join(__dirname, "..", "providers", p + ".js"));
    for (const c of CASES) {
      if (c.only && !c.only.includes(p)) continue;
      const t0 = Date.now();
      const streams = await getStreams(c.id, c.type, c.s, c.e);
      console.log(`\n=== ${p} | ${c.label} | ${streams.length} streams | ${Date.now() - t0}ms`);
      if (!streams.length) failed++;
      for (const st of streams) {
        console.log(`${st.name}\n${st.size}`);
        const problems = checkBadges(st).concat(await checkStream(st));
        console.log(problems.length ? "  ✗ " + problems.join("; ") : "  ✓ playlist OK");
        if (problems.length) failed++;
      }
    }
  }
  console.log(failed ? `\n${failed} problem(s)` : "\nall OK");
  process.exit(failed ? 1 : 0);
})();
