#!/usr/bin/env node
// Download AnimeSalt or MultiMovies streams to disk (needs Node 18+; ffmpeg optional,
// for muxing into .mkv).
//
//   node scripts/download.js --search "naruto"                 find TMDB ids
//   node scripts/download.js 372058 --movie                    Your Name, 1080p, every dub
//   node scripts/download.js 46260 -s 1 -e 1-5 -q 720 -l hin,jpn
//   node scripts/download.js 289517 -s 1 -e 1 -p multimovies   MultiMovies only
//   node scripts/download.js 46260 -s 1 -e 3 --list            show streams only
//
// Uses the built bundles providers/animesalt.js and providers/multimovies.js (run build.py
// first), so it finds titles exactly like the Nuvio plugin. By default AnimeSalt is tried
// first and MultiMovies when AnimeSalt has nothing that works. HLS video and each audio
// track are downloaded as segments and concatenated; with ffmpeg on PATH they are then
// muxed into one .mkv with language tags, without it the parts are kept and the ffmpeg
// command is printed. MultiMovies .mp4 streams are saved as they are.
// Interrupted downloads resume where they stopped when re-run with the same arguments.

const fs = require("fs");
const path = require("path");
const { PROVIDERS, loadBundle, downloadTrack, downloadFile, rankStreams, pickAudios, mux, safeName } = require("./lib/core");

function usage(msg) {
  if (msg) console.error("error: " + msg + "\n");
  console.error(`usage: node scripts/download.js <tmdb-or-imdb-id|prmovies-or-desiserials-or-123moviesfree-or-m2box-or-play4u-or-movi47-or-4kporno-or-pornototale-url> [options]
       node scripts/download.js --search <title>

  --movie              the id is a movie (default: tv)
  -s, --season N       season (tv, default 1)
  -e, --episode LIST   episodes, e.g. 5 or 1-12 or 1,3,7-9 (tv, required)
  -q, --quality H      1080 or 720 (default 1080; falls back to what exists)
  -l, --lang LIST      audio languages to keep, e.g. hin,jpn (default: all; first = default track)
  -p, --provider LIST  animesalt, multimovies, prmovies, desiserials, 123moviesfree, m2box, play4u, movi47, 4kporno, pornototale
                       (default: all in order)
  -o, --out DIR        output folder (default: ./downloads)
  -j, --jobs N         parallel segment downloads (default 8)
  --list               print the streams found and exit
  --keep               keep the .ts parts after muxing`);
  process.exit(msg ? 2 : 0);
}

function parseArgs(argv) {
  const o = { type: "tv", season: 1, quality: 1080, langs: [], out: "downloads", jobs: 8, providers: Object.keys(PROVIDERS), explicitProviders: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) usage(a + " needs a value");
      return argv[++i];
    };
    if (a === "-h" || a === "--help") usage();
    else if (a === "--movie") o.type = "movie";
    else if (a === "--tv") o.type = "tv";
    else if (a === "-s" || a === "--season") o.season = +val();
    else if (a === "-e" || a === "--episode") o.episodes = parseRange(val());
    else if (a === "-q" || a === "--quality") o.quality = parseInt(val());
    else if (a === "-l" || a === "--lang") o.langs = val().toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
    else if (a === "-p" || a === "--provider") { o.providers = val().toLowerCase().split(",").map((x) => x.trim()).filter(Boolean); o.explicitProviders = true; }
    else if (a === "-o" || a === "--out") o.out = val();
    else if (a === "-j" || a === "--jobs") o.jobs = Math.max(1, +val());
    else if (a === "--search") o.search = val();
    else if (a === "--list") o.list = true;
    else if (a === "--keep") o.keep = true;
    else if (a.startsWith("-")) usage("unknown option " + a);
    else if (!o.id) o.id = a;
    else usage("unexpected argument " + a);
  }
  if (!o.search && !o.id) usage("no id or url given");
  if (/^https?:\/\//i.test(o.id || "")) {
    o.url = o.id;
    o.id = "";
    const host = new URL(o.url).hostname.toLowerCase();
    if (/prmovies/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["prmovies"];
    } else if (/desi-serials/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["desiserials"];
    } else if (/123moviesfree/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["123moviesfree"];
    } else if (/m2box/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["m2box"];
    } else if (/play4u/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["play4u"];
    } else if (/movi47/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["movi47"];
    } else if (/4kporno/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["4kporno"];
    } else if (/pornototale/i.test(host)) {
      if (!o.explicitProviders) o.providers = ["pornototale"];
    } else {
      usage("direct URLs are only supported for prmovies, desi-serials, 123moviesfree, m2box, play4u, movi47, 4kporno or pornototale (got " + host + ")");
    }
  }
  if (!o.providers.length) usage("no provider given");
  for (const p of o.providers) if (!PROVIDERS[p]) usage("unknown provider " + p + " (use " + Object.keys(PROVIDERS).join(", ") + ")");
  if (o.id && o.type === "tv" && !o.episodes) usage("tv needs -e/--episode (or pass --movie)");
  return o;
}

function parseRange(s) {
  const out = [];
  for (const part of s.split(",")) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) usage("bad episode list: " + s);
    for (let n = +m[1]; n <= +(m[2] || m[1]); n++) out.push(n);
  }
  return out;
}

// ---- main ----

async function search(nama, query) {
  const q = encodeURIComponent(query);
  const r = await nama.tmdbGet("/search/multi?query=" + q);
  const rows = (r.results || []).filter((x) => x.media_type === "tv" || x.media_type === "movie");
  if (!rows.length) return console.log("no results");
  for (const x of rows.slice(0, 15)) {
    const year = (x.first_air_date || x.release_date || "").slice(0, 4);
    const flag = x.media_type === "movie" ? "--movie" : "-s 1 -e 1";
    console.log(`${String(x.id).padEnd(9)} ${x.media_type.padEnd(6)} ${year || "    "}  ${x.name || x.title}   → ${x.id} ${flag}`);
  }
}

async function downloadOne(bundles, o, episode) {
  const meta = await bundles[0].tmdbMeta(o.id, o.type, o.season, episode);
  const pad = (n) => String(n).padStart(2, "0");
  const what = o.type === "movie" ? `${meta.title} (${meta.year})` : `${meta.title} - S${pad(o.season)}E${pad(episode)}${meta.episodeName ? " - " + meta.episodeName : ""}`;
  console.log("\n" + what);

  let lastErr;
  for (const nama of bundles) {
    const streams = await nama.getStreams(o.id, o.type, o.season, episode);
    if (!streams.length) {
      console.log(`  ${nama.providerName}: no streams`);
      lastErr = lastErr || new Error("no streams found on " + bundles.map((b) => b.providerName).join(" or "));
      continue;
    }
    if (o.list) {
      console.log(`  ${nama.providerName}:`);
      streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
      continue;
    }
    try {
      return await downloadFrom(nama, o, what, streams);
    } catch (e) {
      lastErr = e;
      console.log(`  ${nama.providerName}: ${e.message}`);
    }
  }
  if (o.list) return;
  throw lastErr || new Error("no usable stream");
}

// Multi-audio streams carry every dub; per-language ones are only a fallback.
async function downloadFrom(nama, o, what, streams) {
  const cands = await rankStreams(streams, o.quality);
  let lastErr;
  for (const { stream: s, parts: m } of cands) {
    const audios = pickAudios(m.audios, o.langs);
    if (o.langs.length && !audios.length) {
      lastErr = new Error("none of " + o.langs.join(",") + " in " + (m.audios.map((a) => a.lang).join(",") || "unknown"));
      continue;
    }
    const height = m.kind === "mp4" ? m.height : m.video.height;
    const dir = path.resolve(o.out);
    fs.mkdirSync(dir, { recursive: true });
    const base = path.join(dir, safeName(`${what}${height ? " [" + height + "p]" : ""}`));
    const host = new URL((s.headers && s.headers.Referer) || (m.kind === "mp4" ? m.url : m.video.uri)).host;
    const audioNames = (m.kind === "mp4" ? m.audios : audios).map((a) => a.name).join(", ");
    console.log(`  ${nama.providerName}: ${height || "?"}p ${m.kind === "mp4" ? "mp4 " : ""}from ${host}, audio: ${audioNames || "muxed"}`);
    const track = async (label, uri, file, fetcher) => {
      const show = (p) =>
        process.stdout.write(
          `\r  ${label.padEnd(14)} ${((100 * p.done) / p.total).toFixed(1).padStart(5)}%  ${(p.bytes / 1048576).toFixed(1)} MB  ${(p.speed / 1048576).toFixed(2)} MB/s   `
        );
      let last;
      await fetcher(uri, s.headers, file, { jobs: o.jobs, onProgress: (p) => show((last = p)) });
      process.stdout.write(last && last.seconds ? `(${Math.round(last.seconds / 60)} min)\n` : "\n");
      return file;
    };
    try {
      if (m.kind === "mp4") {
        const outFile = await track("video", m.url, base + ".mp4", downloadFile);
        console.log("  saved " + outFile);
        return;
      }
      const videoFile = await track("video", m.video.uri, base + ".video.ts", downloadTrack);
      const audioFiles = [];
      for (const a of audios) audioFiles.push({ ...a, file: await track(a.name, a.uri, `${base}.${a.lang}.ts`, downloadTrack) });
      const outFile = base + ".mkv";
      const r = await mux(videoFile, audioFiles, outFile, m.video.muxedAudio, o.keep);
      if (!r.muxed) console.log("  ffmpeg not found (Termux: pkg install ffmpeg). Mux later with:\n  " + r.cmd);
      else console.log("  saved " + outFile);
      return;
    } catch (e) {
      lastErr = e;
      console.log("\n  failed: " + e.message + (cands.length > 1 ? " (trying next stream)" : ""));
    }
  }
  throw lastErr || new Error("no usable stream");
}

async function downloadUrl(nama, o) {
  const html = await nama.prFetchText(o.url);
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  const h1 = /<h1[^>]*>([^<]+)<\/h1>/i.exec(html);
  const rawTitle = (og && og[1]) || (h1 && h1[1]) || new URL(o.url).pathname.replace(/^\/|\/$/g, "");
  const what = nama.prDecodeEntities(rawTitle).replace(/\s+Download full Movie.*$/i, "").trim();
  console.log("\n" + what);

  const audios = nama.prDetectAudios({ title: { rendered: what }, class_list: [] }, {});
  const embeds = nama.prExtractEmbeds(html);
  if (!embeds.length) throw new Error("no embeds found on " + o.url);
  const groups = await Promise.all(embeds.map((u) => nama.prResolveEmbed(u, { title: what, type: "movie" }, audios)));
  const streams = nama.namaSortStreams(groups.flat());
  if (!streams.length) throw new Error("no streams found on " + o.url);
  if (o.list) {
    console.log(`  ${nama.providerName}:`);
    return streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
  }
  return downloadFrom(nama, o, what, streams);
}

async function downloadDesiSerialsEpisode(nama, o, title, epUrl) {
  console.log("\n" + title);
  const streams = await nama.dsResolveEpisodeUrl(epUrl, { title, type: "movie" });
  if (!streams.length) throw new Error("no streams found on " + epUrl);
  if (o.list) {
    console.log(`  ${nama.providerName}:`);
    return streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
  }
  const parts = [...new Set(streams.map((s) => (/\bPart\s*\d+\b/i.exec(s.size) || [""])[0]).filter(Boolean))];
  if (parts.length > 1) {
    for (const part of parts) {
      const sub = streams.filter((s) => s.size.includes(part));
      await downloadFrom(nama, o, `${title} - ${part}`, sub);
    }
    return;
  }
  return downloadFrom(nama, o, title, streams);
}

async function downloadDesiSerialsUrl(nama, o) {
  const u = new URL(o.url);
  if (/^\/watch-online\//i.test(u.pathname)) {
    let wanted;
    if (/\/page\/\d+\/?$/i.test(u.pathname) || !o.episodes) {
      const eps = await nama.dsListShowEpisodes(o.url);
      if (!eps.length) throw new Error("no episodes found on " + o.url);
      wanted = o.episodes ? o.episodes.map((n) => eps[n - 1]).filter(Boolean) : [eps[0]];
      if (!wanted.length) throw new Error("episode index out of range (1-" + eps.length + ")");
    } else {
      const first = nama.dsParseShowPage(await nama.dsFetchText(o.url));
      const perPage = first.eps.length;
      if (!perPage) throw new Error("no episodes found on " + o.url);
      const cache = { 1: first.eps };
      wanted = [];
      for (const n of o.episodes) {
        const page = Math.ceil(n / perPage);
        if (page > first.maxPage) throw new Error("episode " + n + " out of range (max page " + first.maxPage + ")");
        if (!cache[page]) cache[page] = nama.dsParseShowPage(await nama.dsFetchText(nama.dsPageUrl(o.url, page))).eps;
        const ep = cache[page][(n - 1) % perPage];
        if (ep) wanted.push(ep);
      }
      if (!wanted.length) throw new Error("no matching episodes found");
    }
    for (const ep of wanted) await downloadDesiSerialsEpisode(nama, o, ep.title, ep.url);
    return;
  }
  const html = await nama.dsFetchText(o.url);
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  const what = nama.dsDecodeEntities((og && og[1]) || u.pathname).replace(/\s*Watch Online.*$/i, "").trim();
  return downloadDesiSerialsEpisode(nama, o, what, o.url);
}

async function downloadWeFeedUrl(nama, o, origin, fns) {
  const u = new URL(o.url);
  const detailPath = u.pathname.replace(/\/+$/, "").split("/").pop();
  if (!detailPath) throw new Error("cannot extract detailPath from " + o.url);
  const token = await nama[fns.ensureToken]();
  const detail = await nama[fns.apiJson](
    origin + "/wefeed-h5api-bff/detail?detailPath=" + encodeURIComponent(detailPath),
    token
  );
  const subject = detail && detail.data && detail.data.subject;
  if (!subject) throw new Error("title not found for " + detailPath);
  const seasons = (detail.data && detail.data.resource && detail.data.resource.seasons) || [];
  const isTv = subject.subjectType === 2 || seasons.some((s) => s.se > 0);
  const title = String(subject.title || detailPath)
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s+\bS\d+\s*-\s*S\d+\b\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const dubs = nama[fns.pickDubs](detail, subject);
  const pad = (n) => String(n).padStart(2, "0");
  const eps = isTv ? (o.episodes || [+(u.searchParams.get("detailEp") || 1)]) : [undefined];
  const season = +(u.searchParams.get("detailSe") || o.season || 1);
  for (const ep of eps) {
    const meta = { type: isTv ? "tv" : "movie", title, season, episode: ep || 0 };
    const what = isTv ? `${title} - S${pad(season)}E${pad(ep)}` : title;
    console.log("\n" + what);
    const groups = await Promise.all(dubs.map((d) => nama[fns.fetchDubStreams](d, meta, token)));
    const streams = nama.namaSortStreams(groups.flat());
    if (!streams.length) throw new Error("no streams found on " + o.url);
    if (o.list) {
      console.log(`  ${nama.providerName}:`);
      streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
      continue;
    }
    await downloadFrom(nama, o, what, streams);
  }
}

async function downloadPlay4uUrl(nama, o) {
  const u = new URL(o.url);
  const sm = /^\/series\/(tt\d+)(?:\/s-(\d+)\/ep-(\d+))?/i.exec(u.pathname);
  const pad = (n) => String(n).padStart(2, "0");
  if (sm) {
    const imdb = sm[1];
    const season = +(sm[2] || o.season || 1);
    const eps = o.episodes || [+(sm[3] || 1)];
    for (const ep of eps) {
      const epUrl = `https://play4u.org/series/${imdb}/s-${pad(season)}/ep-${pad(ep)}`;
      const html = await nama.paFetchHtml(epUrl);
      const play = nama.paExtractPlay(html);
      const title = (play && play.item && (play.item.show_title || play.item.title)) || imdb;
      const what = `${title} - S${pad(season)}E${pad(ep)}`;
      console.log("\n" + what);
      const streams = await nama.paResolvePage(epUrl, { type: "tv", title, season, episode: ep });
      if (!streams.length) throw new Error("no streams found on " + epUrl);
      if (o.list) {
        console.log(`  ${nama.providerName}:`);
        streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
        continue;
      }
      await downloadFrom(nama, o, what, streams);
    }
    return;
  }
  const html = await nama.paFetchHtml(o.url);
  const play = nama.paExtractPlay(html);
  const what = (play && ((play.movie && play.movie.title) || (play.item && play.item.title))) || u.pathname.replace(/^\/|\/$/g, "");
  console.log("\n" + what);
  const streams = await nama.paResolvePage(o.url, { type: "movie", title: what });
  if (!streams.length) throw new Error("no streams found on " + o.url);
  if (o.list) {
    console.log(`  ${nama.providerName}:`);
    return streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
  }
  return downloadFrom(nama, o, what, streams);
}

function parseMovi47Url(rawUrl) {
  const u = new URL(rawUrl);
  if (/^\/watch$/i.test(u.pathname)) {
    const id = u.searchParams.get("id");
    const type = (u.searchParams.get("type") || "movie").toLowerCase() === "tv" ? "tv" : "movie";
    if (!id || !/^\d+$/.test(id)) throw new Error("bad Movi47 watch URL (missing numeric id): " + rawUrl);
    return {
      type,
      tmdbId: id,
      season: +(u.searchParams.get("season") || 1),
      episode: +(u.searchParams.get("episode") || 1),
      slugTitle: id,
    };
  }
  const m = /^\/(movie|tv)\/(.+?)-(\d+)\/?$/i.exec(u.pathname);
  if (!m) throw new Error("expected movi47.site /movie/..., /tv/... or /watch?id=... link");
  const slugTitle = m[2].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { type: m[1].toLowerCase(), tmdbId: m[3], season: 1, episode: 1, slugTitle };
}

async function downloadMovi47Url(nama, o) {
  const info = parseMovi47Url(o.url);
  const pad = (n) => String(n).padStart(2, "0");
  let title = info.slugTitle;
  try {
    const tm = await nama.tmdbMeta(info.tmdbId, info.type, info.season, info.episode);
    if (tm && tm.title) title = tm.title;
  } catch (e) {}
  if (info.type === "tv") {
    const season = +(o.season || info.season || 1);
    const eps = o.episodes || [+(info.episode || 1)];
    for (const ep of eps) {
      const what = `${title} - S${pad(season)}E${pad(ep)}`;
      console.log("\n" + what);
      const streams = await nama.m47ResolveMeta({ type: "tv", tmdbId: info.tmdbId, title, season, episode: ep });
      if (!streams.length) throw new Error("no streams found for " + what);
      if (o.list) {
        console.log(`  ${nama.providerName}:`);
        streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
        continue;
      }
      await downloadFrom(nama, o, what, streams);
    }
    return;
  }
  console.log("\n" + title);
  const streams = await nama.m47ResolveMeta({ type: "movie", tmdbId: info.tmdbId, title });
  if (!streams.length) throw new Error("no streams found on " + o.url);
  if (o.list) {
    console.log(`  ${nama.providerName}:`);
    return streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
  }
  return downloadFrom(nama, o, title, streams);
}

async function download4KPornoUrl(nama, o) {
  const html = await nama.k4FetchText(o.url);
  const what = nama.k4ExtractTitle(html, new URL(o.url).pathname);
  console.log("\n" + what);
  const streams = await nama.k4ResolveUrl(o.url, { type: "movie", title: what });
  if (!streams.length) throw new Error("no streams found on " + o.url);
  if (o.list) {
    console.log(`  ${nama.providerName}:`);
    return streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
  }
  return downloadFrom(nama, o, what, streams);
}

async function downloadPornoTotaleUrl(nama, o) {
  const html = await nama.ptFetchText(o.url);
  const what = nama.ptExtractTitle(html, new URL(o.url).pathname);
  console.log("\n" + what);
  const streams = await nama.ptResolveUrl(o.url, { type: "movie", title: what });
  if (!streams.length) throw new Error("no streams found on " + o.url);
  if (o.list) {
    console.log(`  ${nama.providerName}:`);
    return streams.forEach((s, i) => console.log(`  [${i}] ${s.name}\n      ${s.size.split("\n").join("\n      ")}`));
  }
  return downloadFrom(nama, o, what, streams);
}

(async () => {
  const o = parseArgs(process.argv.slice(2));
  const bundles = o.providers.map((provider) => loadBundle({ provider, needTmdb: !o.url }));
  if (o.search) return search(bundles[0], o.search);
  if (o.url) {
    if (o.providers[0] === "desiserials") return downloadDesiSerialsUrl(bundles[0], o);
    if (o.providers[0] === "123moviesfree") {
      return downloadWeFeedUrl(bundles[0], o, "https://123moviesfree.club", {
        ensureToken: "m123EnsureToken",
        apiJson: "m123ApiJson",
        pickDubs: "m123PickDubs",
        fetchDubStreams: "m123FetchDubStreams",
      });
    }
    if (o.providers[0] === "m2box") {
      return downloadWeFeedUrl(bundles[0], o, "https://m2box.org", {
        ensureToken: "m2bEnsureToken",
        apiJson: "m2bApiJson",
        pickDubs: "m2bPickDubs",
        fetchDubStreams: "m2bFetchDubStreams",
      });
    }
    if (o.providers[0] === "play4u") return downloadPlay4uUrl(bundles[0], o);
    if (o.providers[0] === "movi47") return downloadMovi47Url(bundles[0], o);
    if (o.providers[0] === "4kporno") return download4KPornoUrl(bundles[0], o);
    if (o.providers[0] === "pornototale") return downloadPornoTotaleUrl(bundles[0], o);
    return downloadUrl(bundles[0], o);
  }
  const eps = o.type === "movie" ? [undefined] : o.episodes;
  let failed = 0;
  for (const ep of eps) {
    try {
      await downloadOne(bundles, o, ep);
    } catch (e) {
      failed++;
      console.error("  error: " + e.message);
    }
  }
  if (failed) {
    console.error(`\n${failed} of ${eps.length} failed (re-run to resume)`);
    process.exit(1);
  }
})();
