#!/usr/bin/env node
// NAMA downloader web app: paste an AnimeSalt series (or movie) link, or a MultiMovies
// link / TMDB link / title, pick seasons, episodes, quality and audio languages, and
// download them as .mkv files (MultiMovies .mp4-only streams are saved as .mp4).
//
//   node scripts/server.js            → http://localhost:8888
//   PORT=9000 HOST=0.0.0.0 node scripts/server.js   (HOST=0.0.0.0 exposes it to your LAN)
//
// No npm packages. ffmpeg (pkg install ffmpeg) muxes video + audio into .mkv; without it the
// parts are kept as .ts files. Interrupted episodes resume when queued again.

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const core = require("./lib/core");

const PORT = +process.env.PORT || 8888;
const HOST = process.env.HOST || "127.0.0.1";
let parallel = Math.max(1, Math.min(10, +process.env.NAMA_PARALLEL || 1)); // episodes at a time
const SEG_JOBS = Math.max(1, +process.env.NAMA_JOBS || 8); // segments at a time per track
const SITE = { name: "AnimeSalt", base: "https://animesalt.cx" };
const ALLOWED_HOSTS = ["animesalt.cx", "www.animesalt.cx"];
const MM_KEY = /^mm:(movie\/(\d+)|tv\/(\d+)\/(\d+)\/(\d+))$/; // job key for a MultiMovies item
const M123_KEY = /^m123:([^\/]+)\/(\d+)\/(\d+)$/; // job key for a 123MoviesFree item
const M2B_KEY = /^m2b:([^\/]+)\/(\d+)\/(\d+)$/; // job key for an M2Box item

const phoneDownloads = path.join(os.homedir(), "storage", "downloads");
const DEFAULT_OUT = fs.existsSync(phoneDownloads)
  ? path.join(phoneDownloads, "NAMA")
  : path.join(__dirname, "..", "downloads");
let defaultOut = DEFAULT_OUT;

const nama = core.loadBundle({ provider: "animesalt", needTmdb: false });
const mm = core.loadBundle({ provider: "multimovies", needTmdb: false });
const pr = core.loadBundle({ provider: "prmovies", needTmdb: false });
const ds = core.loadBundle({ provider: "desiserials", needTmdb: false });
const m123 = core.loadBundle({ provider: "123moviesfree", needTmdb: false });
const m2b = core.loadBundle({ provider: "m2box", needTmdb: false });
const pa = core.loadBundle({ provider: "play4u", needTmdb: false });
const m47 = core.loadBundle({ provider: "movi47", needTmdb: false });
function loadOptionalBundle(provider) {
  try {
    return core.loadBundle({ provider, needTmdb: false });
  } catch (e) {
    if (/^missing /.test(e.message)) return null;
    throw e;
  }
}

const k4 = loadOptionalBundle("4kporno");
const pt = loadOptionalBundle("pornototale");

const WEFEED_PROVIDERS = {
  "123moviesfree": {
    id: "123moviesfree",
    name: "123MoviesFree",
    prefix: "m123",
    keyRe: M123_KEY,
    origin: "https://123moviesfree.club",
    refererBase: "https://123moviesfree.club/en/movies/",
    bundle: m123,
    ensureToken: "m123EnsureToken",
    apiJson: "m123ApiJson",
    pickDubs: "m123PickDubs",
    fetchDubStreams: "m123FetchDubStreams",
  },
  m2box: {
    id: "m2box",
    name: "M2Box",
    prefix: "m2b",
    keyRe: M2B_KEY,
    origin: "https://m2box.org",
    refererBase: "https://m2box.org/movies/",
    bundle: m2b,
    ensureToken: "m2bEnsureToken",
    apiJson: "m2bApiJson",
    pickDubs: "m2bPickDubs",
    fetchDubStreams: "m2bFetchDubStreams",
  },
};

// ---- site ----

function decodeEntities(s) {
  return String(s)
    .replace(/&#0?38;|&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function checkUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  if (!ALLOWED_HOSTS.includes(u.hostname)) throw new Error("only " + ALLOWED_HOSTS[0] + " links are supported");
  const m = /^\/(series|movies|episode)\/([^\/]+)/.exec(u.pathname);
  if (!m) throw new Error("expected a /series/, /movies/ or /episode/ link");
  return { url: "https://" + u.hostname + "/" + m[1] + "/" + m[2] + "/", kind: m[1], slug: m[2] };
}

// Finds a working FirePlayer embed on an episode/movie page and parses its master playlist.
async function resolvePage(pageUrl) {
  const html = await nama.namaFetchText(pageUrl);
  const embeds = nama.fpExtractEmbeds(html);
  if (!embeds.length) throw new Error("no video player on " + pageUrl);
  let lastErr;
  for (const emb of embeds) {
    try {
      const headers = nama.fpHeaders(emb);
      const masterUrl = await nama.fpGetMasterUrl(emb, SITE);
      const parsed = nama.fpParseMaster(await core.get(masterUrl, headers), masterUrl);
      if (!parsed.variants.length) throw new Error("no video variants");
      const audios = parsed.media
        .filter((m) => m.type === "AUDIO" && /URI="([^"]+)"/.test(m.line))
        .map((m) => ({ lang: (m.lang || "und").toLowerCase(), name: m.name || m.lang || "Audio", uri: /URI="([^"]+)"/.exec(m.line)[1] }));
      return { host: emb.host, headers, variants: parsed.variants, audios };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function loadAnimeSalt(raw) {
  const { url, kind, slug } = checkUrl(raw);
  if (kind === "episode") {
    // An episode link: offer just that episode, titled from its slug.
    const m = /^(.*)-(\d+)x(\d+)$/.exec(slug);
    const title = m ? m[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : slug;
    const probe = await resolvePage(url);
    return result(title, "tv", m ? [{ s: +m[2], e: +m[3], url }] : [{ s: 1, e: 1, url }], probe);
  }
  const html = await nama.namaFetchText(url);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html);
  const og = /property="og:title" content="([^"]+)"/.exec(html);
  const title = decodeEntities((h1 ? h1[1].replace(/<[^>]+>/g, "") : "") || (og ? og[1].split(" - ")[0] : "") || slug);
  if (kind === "movies") return result(title, "movie", [{ s: 0, e: 0, url }], await resolvePage(url));
  const eps = await nama.toroAllEpisodes(SITE.base, url);
  if (!eps.length) throw new Error("no episodes found on the series page");
  const items = eps.map((x) => ({ s: x.s, e: x.e, url: x.url }));
  return result(title, "tv", items, await resolvePage(items[0].url));
}

function result(title, type, items, probe) {
  const heights = [...new Set(probe.variants.map((v) => v.height).filter(Boolean))].sort((a, b) => b - a);
  return { provider: "animesalt", title, type, items, heights, langs: probe.audios.map((a) => ({ lang: a.lang, name: a.name })), host: probe.host };
}

// ---- MultiMovies (works from TMDB ids, like the Nuvio plugin) ----

function needTmdb() {
  if (/PUT_YOUR_TMDB_API_KEY_HERE/.test(mm.TMDB_API_KEY)) throw new Error("multimovies bundle has no TMDB key: rebuild with NAMA_TMDB_KEY set");
}

async function prMoviesResolveUrl(pageUrl, quality) {
  const html = await pr.prFetchText(pageUrl);
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const rawTitle = (og && og[1]) || (h1 && h1[1].replace(/<[^>]+>/g, "")) || new URL(pageUrl).pathname.replace(/^\/|\/$/g, "");
  const title = decodeEntities(rawTitle).replace(/\s+Download full Movie.*$/i, "").trim();
  const audios = pr.prDetectAudios({ title: { rendered: title }, class_list: [] }, {});
  const embeds = pr.prExtractEmbeds(html);
  if (!embeds.length) throw new Error("no video player on " + pageUrl);
  const groups = await Promise.all(embeds.map((u) => pr.prResolveEmbed(u, { title, type: "movie" }, audios)));
  const streams = pr.namaSortStreams(groups.flat());
  const ranked = await core.rankStreams(streams, quality || 1080);
  if (!ranked.length) throw new Error("no working stream on " + pageUrl);
  return { title, audios, ranked };
}

async function loadPRMovies(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  const pageUrl = u.href;
  const { title, audios, ranked } = await prMoviesResolveUrl(pageUrl, 1080);
  const m = /\bSeason\s*0?(\d+).*?\b(?:Episode|Ep)\s*0?(\d+)\b/i.exec(title);
  const type = m ? "tv" : "movie";
  const items = m ? [{ s: +m[1], e: +m[2], url: pageUrl }] : [{ s: 0, e: 0, url: pageUrl }];
  const heights = [...new Set(ranked.map((c) => c.parts.video.height).filter(Boolean))].sort((a, b) => b - a);
  const host = [...new Set(ranked.map((c) => c.stream.size.split("\n").pop().replace(/^\S+\s*PRMovies\s*\|\s*/i, "")))].join(", ");
  return { provider: "prmovies", title, type, items, heights: heights.length ? heights : [1080], langs: audios, host };
}

async function loadDesiSerials(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  const pageUrl = u.href;
  let title = u.pathname.replace(/^\/|\/$/g, "").split("/").pop() || "DesiSerials";
  let items;
  if (/^\/watch-online\//i.test(u.pathname)) {
    const html = await ds.dsFetchText(pageUrl);
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    if (h1) title = decodeEntities(h1[1].replace(/<[^>]+>/g, "")).replace(/\s*Watch.*$/i, "").trim();
    const eps = /\/page\/\d+\/?$/i.test(u.pathname)
      ? await ds.dsListShowEpisodes(pageUrl)
      : await ds.dsListAllEpisodes(pageUrl, 12);
    if (!eps.length) throw new Error("no episodes found on " + pageUrl);
    items = eps.slice().reverse().map((ep, i) => ({ s: 1, e: i + 1, url: ep.url }));
  } else {
    const html = await ds.dsFetchText(pageUrl);
    const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
    if (og) title = decodeEntities(og[1]).replace(/\s*Watch Online.*$/i, "").trim();
    items = [{ s: 1, e: 1, url: pageUrl }];
  }
  const streams = await ds.dsResolveEpisodeUrl(items[items.length - 1].url, { title, type: "movie" });
  const ranked = await core.rankStreams(streams, 1080);
  if (!ranked.length) throw new Error("no working stream on " + items[0].url);
  const heights = [...new Set(ranked.map((c) => c.parts.video.height).filter(Boolean))].sort((a, b) => b - a);
  return { provider: "desiserials", title, type: "tv", items, heights: heights.length ? heights : [480], langs: [{ lang: "hi", name: "Hindi" }], host: "flow.tvlogy.to" };
}

async function weFeedFetchCaptions(cfg, detailPath, subjectIds, se, ep, token) {
  const ids = (Array.isArray(subjectIds) ? subjectIds : [subjectIds]).filter((id, i, a) => id && a.indexOf(id) === i);
  const headers = {
    Referer: cfg.refererBase + detailPath,
    "x-fetc-url": "h5sec\u00a0",
    "x-fetch-thief": "everyday\u00a0",
    "X-Source": "",
  };
  for (const subjectId of ids) {
    try {
      const url =
        `https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/download?subjectId=${encodeURIComponent(subjectId)}&se=${se}&ep=${ep}&detailPath=${encodeURIComponent(detailPath)}`;
      const dl = await cfg.bundle[cfg.apiJson](url, token, { headers });
      const caps = (dl && dl.data && dl.data.captions) || [];
      const seen = {};
      const list = caps
        .filter((c) => c && c.url)
        .map((c) => {
          const lang = String(c.lan || "").toLowerCase().replace(/^in_id$/, "id").trim() || "und";
          return { lang, name: c.lanName || lang, url: c.url };
        })
        .filter((c) => (seen[c.lang] ? false : (seen[c.lang] = true)));
      if (list.length) return list;
    } catch (e) {}
  }
  return [];
}

async function loadWeFeed(cfg, raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  const detailPath = u.pathname.replace(/\/+$/, "").split("/").pop();
  if (!detailPath) throw new Error("cannot extract detailPath from " + raw);
  const b = cfg.bundle;
  const token = await b[cfg.ensureToken]();
  const detail = await b[cfg.apiJson](
    cfg.origin + "/wefeed-h5api-bff/detail?detailPath=" + encodeURIComponent(detailPath),
    token
  );
  const subject = detail && detail.data && detail.data.subject;
  if (!subject) throw new Error("title not found on " + cfg.name);
  const seasons = (detail.data && detail.data.resource && detail.data.resource.seasons) || [];
  const isTv = subject.subjectType === 2 || seasons.some((s) => s.se > 0);
  const title = String(subject.title || detailPath)
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s+\bS\d+\s*-\s*S\d+\b\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const items = [];
  if (isTv) {
    seasons
      .filter((s) => s.se > 0 && (s.maxEp > 0 || s.allEp))
      .sort((a, b) => a.se - b.se)
      .forEach((s) => {
        const epNums = s.allEp
          ? String(s.allEp).split(",").map((x) => parseInt(x.trim(), 10)).filter((n) => n > 0)
          : Array.from({ length: s.maxEp }, (_, i) => i + 1);
        epNums.forEach((e) => items.push({ s: s.se, e, url: `${cfg.prefix}:${detailPath}/${s.se}/${e}` }));
      });
    if (!items.length) items.push({ s: 1, e: 1, url: `${cfg.prefix}:${detailPath}/1/1` });
  } else {
    items.push({ s: 0, e: 0, url: `${cfg.prefix}:${detailPath}/0/0` });
  }
  const dubs = b[cfg.pickDubs](detail, subject);
  const probes = [items[0], items[1], items[items.length - 1]].filter((x, i, a) => x && a.indexOf(x) === i);
  let streams = [];
  let probed = probes[0] || items[0];
  let workingDubs = [];
  for (const p of probes) {
    const probeMeta = { type: isTv ? "tv" : "movie", title, season: p.s, episode: p.e };
    const groups = await Promise.all(dubs.map((d) => b[cfg.fetchDubStreams](d, probeMeta, token)));
    streams = b.namaSortStreams(groups.flat());
    if (streams.length) {
      probed = p;
      workingDubs = dubs.filter((_, i) => groups[i] && groups[i].length);
      break;
    }
  }
  const caps = await weFeedFetchCaptions(cfg, detailPath, [subject.subjectId, ...dubs.map((d) => d.subjectId)], probed.s, probed.e, token);
  const subs = caps.map((c) => ({ lang: c.lang, name: c.name }));
  const seasonHeights = [...new Set(seasons.flatMap((s) => (s.resolutions || []).map((r) => r.resolution)).filter((h) => h >= 720))].sort((a, b) => b - a);
  const heights = streams.length
    ? [...new Set(streams.map((s) => parseInt(s.name, 10)).filter(Boolean))].sort((a, b) => b - a)
    : seasonHeights.length ? seasonHeights : [1080, 720];
  const langDubs = workingDubs.length ? workingDubs : dubs;
  const langs = langDubs
    .map((d) => ({ lang: d.iso, name: b.namaLangFull(d.iso) }))
    .filter((l, i, arr) => l.lang && arr.findIndex((x) => x.lang === l.lang) === i);
  const hostRe = new RegExp("^\\S+\\s*" + cfg.name + "\\s*\\|\\s*", "i");
  const host = streams.length ? streams[0].size.split("\n").pop().replace(hostRe, "") : "aoneroom";
  const warn = streams.length ? "" : "Sampled episodes had no stream; other episodes may still work.";
  return { provider: cfg.id, title, type: isTv ? "tv" : "movie", items, heights, langs, subs, host, warn };
}

async function loadPlay4u(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  const sm = /^\/series\/(tt\d+)(?:\/s-(\d+)\/ep-(\d+))?/i.exec(u.pathname);
  const items = [];
  let title = "";
  let firstHtml = "";
  let isTv = false;
  if (sm) {
    isTv = true;
    const imdb = sm[1];
    firstHtml = await pa.paFetchHtml(`https://play4u.org/series/${imdb}`);
    const play = pa.paExtractPlay(firstHtml);
    title = (play && play.item && (play.item.show_title || play.item.title)) || imdb;
    const epRe = new RegExp(`href="(/series/${imdb}/s-(\\d+)/ep-(\\d+))"`, "gi");
    const seen = {};
    const seasonStarts = {};
    const addFromHtml = (html) => {
      let m;
      epRe.lastIndex = 0;
      while ((m = epRe.exec(html))) {
        const s = +m[2], e = +m[3];
        const key = `${s}:${e}`;
        if (!seen[key]) {
          seen[key] = true;
          items.push({ s, e, url: `https://play4u.org${m[1]}` });
        }
        if (!seasonStarts[s]) seasonStarts[s] = `https://play4u.org/series/${imdb}/s-${String(s).padStart(2, "0")}/ep-01`;
      }
    };
    addFromHtml(firstHtml);
    const curS = play && play.item && /s(\d+)e\d+/i.exec(play.item.viewkey || "");
    const curSeason = curS ? +curS[1] : 0;
    const otherSeasons = Object.keys(seasonStarts).filter((s) => +s !== curSeason).map((s) => seasonStarts[s]);
    if (otherSeasons.length) {
      const pages = await Promise.all(otherSeasons.map((su) => pa.paFetchHtml(su).catch(() => "")));
      pages.forEach((h) => h && addFromHtml(h));
    }
    items.sort((a, b) => a.s - b.s || a.e - b.e);
    if (!items.length) items.push({ s: +(sm[2] || 1), e: +(sm[3] || 1), url: u.href });
  } else {
    firstHtml = await pa.paFetchHtml(u.href);
    const play = pa.paExtractPlay(firstHtml);
    title = (play && ((play.movie && play.movie.title) || (play.item && play.item.title))) || u.pathname.replace(/^\/|\/$/g, "");
    items.push({ s: 0, e: 0, url: u.href });
  }
  const probeItem = items[0];
  const streams = await pa.paResolvePage(probeItem.url, { type: isTv ? "tv" : "movie", title, season: probeItem.s, episode: probeItem.e });
  if (!streams.length) throw new Error("no working stream on " + probeItem.url);
  const heights = [...new Set(streams.map((s) => parseInt(s.name, 10)).filter(Boolean))].sort((a, b) => b - a);
  const parsed = await core.parseStream(streams[0]);
  const langs = (parsed.audios || []).map((a) => ({ lang: a.lang, name: a.name }));
  const subs = (parsed.subs || []).map((s) => ({ lang: s.lang, name: s.name }));
  const host = streams[0].size.split("\n").pop().replace(/^\S+\s*Play4u\s*\|\s*/i, "");
  return { provider: "play4u", title, type: isTv ? "tv" : "movie", items, heights: heights.length ? heights : [1080, 720], langs, subs, host };
}

function parseMovi47Url(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  if (/^\/watch$/i.test(u.pathname)) {
    const id = u.searchParams.get("id");
    const type = (u.searchParams.get("type") || "movie").toLowerCase() === "tv" ? "tv" : "movie";
    if (!id || !/^\d+$/.test(id)) throw new Error("bad Movi47 watch URL");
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

async function loadMovi47(raw) {
  const info = parseMovi47Url(raw);
  let title = info.slugTitle;
  const items = [];
  if (info.type === "tv") {
    try {
      const d = await m47.tmdbGet("/tv/" + info.tmdbId);
      if (d && d.name) title = d.name;
      for (const s of d.seasons || []) {
        if (s.season_number < 1) continue;
        for (let e = 1; e <= (s.episode_count || 0); e++) {
          items.push({ s: s.season_number, e, url: `https://movi47.site/watch?id=${info.tmdbId}&type=tv&season=${s.season_number}&episode=${e}` });
        }
      }
    } catch (e) {}
    if (!items.length) {
      items.push({ s: info.season || 1, e: info.episode || 1, url: `https://movi47.site/watch?id=${info.tmdbId}&type=tv&season=${info.season || 1}&episode=${info.episode || 1}` });
    }
  } else {
    try {
      const d = await m47.tmdbGet("/movie/" + info.tmdbId);
      if (d && d.title) title = d.title;
    } catch (e) {}
    items.push({ s: 0, e: 0, url: `https://movi47.site/watch?id=${info.tmdbId}&type=movie` });
  }
  const probe = items[0];
  const streams = await m47.m47ResolveMeta({ type: info.type, tmdbId: info.tmdbId, title, season: probe.s, episode: probe.e });
  if (!streams.length) throw new Error("no working stream on Movi47 for " + title);
  const heights = [...new Set(streams.map((s) => parseInt(s.name, 10)).filter(Boolean))].sort((a, b) => b - a);
  const parsed = await core.parseStream(streams[0]);
  const langs = (parsed.audios || []).map((a) => ({ lang: a.lang, name: a.name }));
  const subs = (parsed.subs || []).map((s) => ({ lang: s.lang, name: s.name }));
  const host = streams[0].size.split("\n").pop().replace(/^\S+\s*Movi47\s*\|\s*/i, "");
  return { provider: "movi47", title, type: info.type, items, heights: heights.length ? heights : [1080, 720], langs, subs, host };
}

async function load4KPorno(raw) {
  if (!k4) throw new Error("4kporno provider bundle is missing (providers/4kporno.js)");
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  const pageUrl = u.href;
  const html = await k4.k4FetchText(pageUrl);
  const title = k4.k4ExtractTitle(html, u.pathname);
  const streams = await k4.k4ResolveUrl(pageUrl, { type: "movie", title });
  if (!streams.length) throw new Error("no working stream on " + pageUrl);
  const heights = [...new Set(streams.map((s) => parseInt(s.name, 10)).filter(Boolean))].sort((a, b) => b - a);
  return { provider: "4kporno", title, type: "movie", items: [{ s: 0, e: 0, url: pageUrl }], heights: heights.length ? heights : [2160, 1080, 720], langs: [], host: u.hostname };
}

async function loadPornoTotale(raw) {
  if (!pt) throw new Error("pornototale provider bundle is missing (providers/pornototale.js)");
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch (e) {
    throw new Error("not a valid link");
  }
  const pageUrl = u.href;
  const html = await pt.ptFetchText(pageUrl);
  const title = pt.ptExtractTitle(html, u.pathname);
  const streams = await pt.ptResolveUrl(pageUrl, { type: "movie", title });
  if (!streams.length) throw new Error("no working stream on " + pageUrl);
  const heights = [...new Set(streams.map((s) => parseInt(s.name, 10)).filter(Boolean))].sort((a, b) => b - a);
  return { provider: "pornototale", title, type: "movie", items: [{ s: 0, e: 0, url: pageUrl }], heights: heights.length ? heights : [1080, 720], langs: [], host: u.hostname };
}

// What the input names: an AnimeSalt link, a PRMovies link, a DesiSerials link, a 123MoviesFree link, a 4KPorno link, a PornoTotale link, a MultiMovies or TMDB title, or search words.
async function loadSeries(raw) {
  const text = String(raw || "").trim();
  if (!text) throw new Error("paste a link or type a title");
  let u = null;
  try {
    u = new URL(text);
  } catch (e) {}
  if (u && ALLOWED_HOSTS.includes(u.hostname)) return loadAnimeSalt(text);
  if (u && /prmovies/i.test(u.hostname)) return loadPRMovies(text);
  if (u && /desi-serials/i.test(u.hostname)) return loadDesiSerials(text);
  if (u && /123moviesfree/i.test(u.hostname)) return loadWeFeed(WEFEED_PROVIDERS["123moviesfree"], text);
  if (u && /m2box/i.test(u.hostname)) return loadWeFeed(WEFEED_PROVIDERS.m2box, text);
  if (u && /play4u/i.test(u.hostname)) return loadPlay4u(text);
  if (u && /movi47/i.test(u.hostname)) return loadMovi47(text);
  if (u && /4kporno/i.test(u.hostname)) return load4KPorno(text);
  if (u && /pornototale/i.test(u.hostname)) return loadPornoTotale(text);
  needTmdb();
  if (u && /(^|\.)themoviedb\.org$/.test(u.hostname)) {
    const m = /^\/(tv|movie)\/(\d+)/.exec(u.pathname);
    if (!m) throw new Error("expected a themoviedb.org/tv/… or /movie/… link");
    return loadMultiMovies(m[1], m[2]);
  }
  if (u && /multimovies/.test(u.hostname)) {
    const { type, id } = await mmTitleFromPage(u.href);
    return loadMultiMovies(type, id);
  }
  if (u) throw new Error("links from " + u.hostname + " are not supported (AnimeSalt, PRMovies, MultiMovies or TMDB)");
  const id = /^(tv|movie)[\s\/:-]*(\d+)$/i.exec(text);
  if (id) return loadMultiMovies(id[1].toLowerCase(), id[2]);
  return { search: await mmSearchTitles(text) };
}

// A MultiMovies page's servers carry the TMDB id (…/tv/289517/1/1, …?id=289517).
async function mmTitleFromPage(url) {
  const html = await mm.namaFetchText(url);
  const cfg = mm.mmJsonAfter(html, "const watchConfig =");
  const servers = (cfg && cfg.initialServers) || [];
  const count = {};
  let type = /\/movies?\//.test(new URL(url).pathname) ? "movie" : "tv";
  for (const s of servers) {
    const m = /\/(tv|movie)\/(\d+)|[?&](?:tmdb_?)?id=(\d+)/.exec(s.url || "");
    if (!m) continue;
    if (m[1]) type = m[1];
    const id = m[2] || m[3];
    count[id] = (count[id] || 0) + 1;
  }
  const id = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
  if (!id) throw new Error("couldn't find the TMDB id on that MultiMovies page");
  return { type, id };
}

async function mmSearchTitles(query) {
  const base = await mm.mmBase();
  const rows = await mm.mmSearch(base, query);
  if (!rows.length) throw new Error("nothing found on MultiMovies for " + JSON.stringify(query));
  return rows.slice(0, 20).map((r) => ({ title: r.title, type: r.type, url: r.url, poster: r.poster ? "https://image.tmdb.org/t/p/w92" + r.poster : "" }));
}

async function loadMultiMovies(type, id) {
  const isMovie = type === "movie";
  const d = await mm.tmdbGet((isMovie ? "/movie/" : "/tv/") + id);
  if (!d || !d.id) throw new Error("TMDB has no " + type + " " + id);
  const year = ((isMovie ? d.release_date : d.first_air_date) || "").slice(0, 4);
  const title = (isMovie ? d.title : d.name) + (isMovie && year ? " (" + year + ")" : "");
  let items;
  if (isMovie) items = [{ s: 0, e: 0, url: "mm:movie/" + d.id }];
  else {
    const today = new Date().toISOString().slice(0, 10);
    const seasons = (d.seasons || []).filter((x) => x.season_number > 0 && x.episode_count > 0);
    const lists = await Promise.all(
      seasons.map((x) =>
        mm
          .tmdbGet("/tv/" + d.id + "/season/" + x.season_number)
          .then((sd) => (sd.episodes || []).filter((ep) => ep.air_date && ep.air_date <= today).map((ep) => ep.episode_number))
          .catch(() => Array.from({ length: x.episode_count }, (_, i) => i + 1))
          .then((eps) => eps.map((e) => ({ s: x.season_number, e, url: `mm:tv/${d.id}/${x.season_number}/${e}` })))
      )
    );
    items = [].concat(...lists);
    if (!items.length) throw new Error("TMDB lists no aired episodes for " + title);
  }
  // Probe so the page can offer the real qualities and languages: the first episode, and
  // the latest one when the first has nothing.
  const keys = isMovie ? [items[0].url] : [...new Set([items[0].url, items[items.length - 1].url])];
  let found = null;
  const reasons = [];
  for (const key of keys) {
    const r = await tmdbCandidates(key, 1080);
    if (r.ranked.length) {
      found = r;
      break;
    }
    reasons.push(r.why);
  }
  if (!found) {
    const what = isMovie ? title : keys.map((k) => { const m = MM_KEY.exec(k); return `S${m[4]}E${m[5]}`; }).join(" and ");
    const msg = `No working stream for ${what} on MultiMovies or AnimeSalt right now (${reasons[reasons.length - 1]}).`;
    if (isMovie) throw new Error(msg);
    return { provider: "multimovies", title, type, items, heights: [1080, 720], langs: [], host: "", warn: msg + " Qualities and languages couldn't be checked; other episodes may still work." };
  }
  const ranked = found.ranked;
  const heights = [...new Set(ranked.map((c) => (c.parts.kind === "mp4" ? c.parts.height : c.parts.video.height)).filter(Boolean))].sort((a, b) => b - a);
  const langs = [];
  for (const c of ranked) for (const a of c.parts.audios) if (!langs.some((l) => core.langMatches(l, a.lang) || l.name === a.name)) langs.push({ lang: a.lang, name: a.name });
  const servers = [...new Set(ranked.map((c) => c.stream.size.split("\n").pop().replace(/^\S+\s*/, "")))];
  // The first episode had nothing but the latest did: say so, or S1E1 fails with no hint why.
  const warn = reasons.length
    ? `No working stream for S${items[0].s}E${items[0].e} right now (${reasons[0]}), but the latest episode works. Earlier episodes may fail until the blocked servers answer again.`
    : undefined;
  return { provider: "multimovies", title, type, items, heights: heights.length ? heights : [1080], langs, host: servers.join(", "), warn };
}

// Why a provider found nothing, from its log lines: "Vidbolt: HTTP 403, Nexus: HTTP 429".
function whyNone(bundle, since) {
  const out = [];
  for (const line of bundle.logs.slice(since)) {
    const m = /^\[[^\]]+\]\s*([^:]{1,30}):\s*(.*?)(?:\s+https?:\/\/\S+)?$/.exec(line);
    if (m && !out.some((x) => x.startsWith(m[1] + ":"))) out.push(m[1] + ": " + m[2].slice(0, 60));
  }
  return out.length ? out.join(", ") + "; the rest don't have it" : "not found";
}

// A TMDB-based item (mm:… key): MultiMovies first, then AnimeSalt (anime only), which
// finds titles from TMDB ids too. Returns { ranked, why }.
async function tmdbCandidates(key, quality) {
  const m = MM_KEY.exec(key);
  const why = [];
  for (const bundle of [mm, nama, pr]) {
    const since = bundle.logs.length;
    let streams = [];
    try {
      streams = m[2] ? await bundle.getStreams(m[2], "movie") : await bundle.getStreams(m[3], "tv", +m[4], +m[5]);
    } catch (e) {
      why.push(bundle.providerName + ": " + e.message);
      continue;
    }
    const ranked = await core.rankStreams(streams, quality);
    if (ranked.length) return { ranked, why: "" };
    why.push(bundle.providerName + ": " + (streams.length ? "streams could not be read" : whyNone(bundle, since)));
  }
  return { ranked: [], why: why.join(" · ") };
}

// ---- jobs ----

let nextId = 1;
const jobs = [];

function addJobs(body) {
  const title = core.safeName(body.title || "Download");
  const out = path.resolve(String(body.out || defaultOut).replace(/^~(?=$|\/)/, os.homedir()));
  const quality = +body.quality || 1080;
  const langs = Array.isArray(body.langs) ? body.langs.map(String) : [];
  const subs = Array.isArray(body.subs) ? body.subs.map(String) : [];
  const subMode = ["sidecar", "mux_mp4"].includes(body.subMode) ? body.subMode : "mux";
  const items = Array.isArray(body.items) ? body.items : [];
  let added = 0;
  const provider =
    body.provider === "multimovies"
      ? "multimovies"
      : body.provider === "prmovies"
        ? "prmovies"
        : body.provider === "desiserials"
          ? "desiserials"
          : body.provider === "123moviesfree"
            ? "123moviesfree"
            : body.provider === "m2box"
              ? "m2box"
              : body.provider === "play4u"
                ? "play4u"
                : body.provider === "movi47"
                  ? "movi47"
                  : body.provider === "4kporno"
                  ? "4kporno"
                  : body.provider === "pornototale"
                    ? "pornototale"
                    : "animesalt";
  for (const it of items) {
    let url;
    if (provider === "multimovies") {
      url = String(it.url);
      if (!MM_KEY.test(url)) throw new Error("bad MultiMovies item " + url);
    } else if (WEFEED_PROVIDERS[provider]) {
      url = String(it.url);
      if (!WEFEED_PROVIDERS[provider].keyRe.test(url)) throw new Error("bad " + WEFEED_PROVIDERS[provider].name + " item " + url);
    } else if (provider === "play4u") {
      const pau = new URL(String(it.url));
      if (!/play4u/i.test(pau.hostname)) throw new Error("bad Play4u link " + it.url);
      url = pau.href;
    } else if (provider === "movi47") {
      const m47u = new URL(String(it.url));
      if (!/movi47/i.test(m47u.hostname)) throw new Error("bad Movi47 link " + it.url);
      url = m47u.href;
    } else if (provider === "4kporno") {
      const ku = new URL(String(it.url));
      if (!/4kporno/i.test(ku.hostname)) throw new Error("bad 4KPorno link " + it.url);
      url = ku.href;
    } else if (provider === "pornototale") {
      const pu2 = new URL(String(it.url));
      if (!/pornototale/i.test(pu2.hostname)) throw new Error("bad PornoTotale link " + it.url);
      url = pu2.href;
    } else if (provider === "prmovies") {
      const pu = new URL(String(it.url));
      if (!/prmovies/i.test(pu.hostname)) throw new Error("bad PRMovies link " + it.url);
      url = pu.href;
    } else if (provider === "desiserials") {
      const du = new URL(String(it.url));
      if (!/desi-serials/i.test(du.hostname)) throw new Error("bad DesiSerials link " + it.url);
      url = du.href;
    } else url = checkUrl(it.url).url;
    if (jobs.some((j) => j.url === url && ["queued", "starting", "downloading", "muxing"].includes(j.status))) continue;
    const movie = body.type === "movie";
    const pad = (n) => String(n).padStart(2, "0");
    jobs.push({
      id: nextId++,
      title,
      label: movie ? title : `S${pad(it.s)}E${pad(it.e)}`,
      provider,
      url,
      s: +it.s,
      e: +it.e,
      movie,
      quality,
      langs,
      subs,
      subMode,
      out,
      status: "queued",
      track: "",
      trackNo: 0,
      trackCount: 0,
      pct: 0,
      bytes: 0,
      speed: 0,
      file: "",
      note: "",
      error: "",
    });
    added++;
  }
  pump();
  return added;
}

let running = 0;
function pump() {
  while (running < parallel) {
    const job = jobs.find((j) => j.status === "queued");
    if (!job) return;
    running++;
    job.status = "starting";
    runJob(job)
      .catch((e) => {
        if (e instanceof core.Cancelled || job.cancel) job.status = "cancelled";
        else {
          job.status = "error";
          job.error = e.message;
        }
      })
      .finally(() => {
        running--;
        pump();
      });
  }
}

// The stream to download, as { kind: "hls", video, audios, headers } or { kind: "mp4", url, height, audios, headers }.
async function animeSaltCandidates(job) {
  const probe = await resolvePage(job.url);
  const variants = probe.variants.slice().sort((a, b) => {
    const d = Math.abs(a.height - job.quality) - Math.abs(b.height - job.quality);
    return d || b.height - a.height;
  });
  const v = variants[0];
  return [{ kind: "hls", headers: probe.headers, video: { height: v.height, uri: v.uri, muxedAudio: !/AUDIO=/.test(v.inf) }, audios: probe.audios }];
}

async function multiMoviesCandidates(job) {
  const r = await tmdbCandidates(job.url, job.quality);
  if (!r.ranked.length) throw new Error("no working stream: " + r.why);
  return r.ranked.map((c) => ({ ...c.parts, headers: c.stream.headers || {} }));
}

async function prMoviesCandidates(job) {
  const { ranked } = await prMoviesResolveUrl(job.url, job.quality);
  return ranked.map((c) => ({ ...c.parts, headers: c.stream.headers || {} }));
}

async function desiSerialsCandidates(job) {
  const streams = await ds.dsResolveEpisodeUrl(job.url, { title: job.title, type: "movie" });
  const ranked = await core.rankStreams(streams, job.quality);
  if (!ranked.length) throw new Error("no working stream on " + job.url);
  return ranked.map((c) => {
    const pm = /\bPart\s*\d+\b/i.exec(c.stream.size || "");
    return { ...c.parts, headers: c.stream.headers || {}, part: pm ? pm[0] : "" };
  });
}

async function weFeedCandidates(cfg, job) {
  const m = cfg.keyRe.exec(job.url);
  if (!m) throw new Error("bad " + cfg.name + " key " + job.url);
  const detailPath = m[1];
  const season = +m[2];
  const episode = +m[3];
  const b = cfg.bundle;
  const token = await b[cfg.ensureToken]();
  const detail = await b[cfg.apiJson](
    cfg.origin + "/wefeed-h5api-bff/detail?detailPath=" + encodeURIComponent(detailPath),
    token
  );
  const subject = detail && detail.data && detail.data.subject;
  if (!subject) throw new Error("title not found on " + cfg.name);
  const dubs = b[cfg.pickDubs](detail, subject);
  const meta = { type: job.movie ? "movie" : "tv", title: job.title, season, episode };
  const [groups, caps] = await Promise.all([
    Promise.all(dubs.map((d) => b[cfg.fetchDubStreams](d, meta, token))),
    job.subs && job.subs.length ? weFeedFetchCaptions(cfg, detailPath, [subject.subjectId, ...dubs.map((d) => d.subjectId)], season, episode, token) : Promise.resolve([]),
  ]);
  const streams = b.namaSortStreams(groups.flat());
  const ranked = await core.rankStreams(streams, job.quality);
  if (!ranked.length) throw new Error("no working stream on " + cfg.name);
  const wantedSubs = job.subs && job.subs.length ? caps.filter((s) => job.subs.includes(s.lang)) : [];
  // Build lowest-resolution MP4 map per language so multi-language selections can mux extra audio tracks.
  const byLang = {};
  dubs.forEach((d, i) => {
    const list = groups[i] || [];
    if (!list.length || byLang[d.iso.toLowerCase()]) return;
    const sorted = list.slice().sort((a, b) => (parseInt(a.name, 10) || 9999) - (parseInt(b.name, 10) || 9999));
    byLang[d.iso.toLowerCase()] = { lang: d.iso.toLowerCase(), name: b.namaLangFull(d.iso), url: sorted[0].url };
  });
  return ranked.map((c) => {
    const primary = (c.parts.audios[0] && c.parts.audios[0].lang) || "";
    const extraAudios = (job.langs || [])
      .map((l) => l.toLowerCase())
      .filter((l) => l !== primary && byLang[l])
      .map((l) => byLang[l]);
    return { ...c.parts, headers: c.stream.headers || {}, subs: wantedSubs, extraAudios };
  });
}

async function paCandidates(job) {
  const streams = await pa.paResolvePage(job.url, { type: job.movie ? "movie" : "tv", title: job.title, season: job.s, episode: job.e });
  const ranked = await core.rankStreams(streams, job.quality);
  if (!ranked.length) throw new Error("no working stream on " + job.url);
  return ranked.map((c) => ({ ...c.parts, headers: c.stream.headers || {} }));
}

async function m47Candidates(job) {
  const info = parseMovi47Url(job.url);
  const streams = await m47.m47ResolveMeta({ type: job.movie ? "movie" : "tv", tmdbId: info.tmdbId, title: job.title, season: job.s, episode: job.e });
  const ranked = await core.rankStreams(streams, job.quality);
  if (!ranked.length) throw new Error("no working stream on " + job.url);
  return ranked.map((c) => ({ ...c.parts, headers: c.stream.headers || {} }));
}

async function k4Candidates(job) {
  if (!k4) throw new Error("4kporno provider bundle is missing (providers/4kporno.js)");
  const streams = await k4.k4ResolveUrl(job.url, { type: "movie", title: job.title });
  const ranked = await core.rankStreams(streams, job.quality);
  if (!ranked.length) throw new Error("no working stream on " + job.url);
  return ranked.map((c) => ({ ...c.parts, headers: c.stream.headers || {} }));
}

async function ptCandidates(job) {
  if (!pt) throw new Error("pornototale provider bundle is missing (providers/pornototale.js)");
  const streams = await pt.ptResolveUrl(job.url, { type: "movie", title: job.title });
  const ranked = await core.rankStreams(streams, job.quality);
  if (!ranked.length) throw new Error("no working stream on " + job.url);
  return ranked.map((c) => ({ ...c.parts, headers: c.stream.headers || {} }));
}

async function runJob(job) {
  const pad = (n) => String(n).padStart(2, "0");
  const dir = job.movie ? job.out : path.join(job.out, job.title, "Season " + pad(job.s));
  const cands =
    job.provider === "multimovies"
      ? await multiMoviesCandidates(job)
      : job.provider === "prmovies"
        ? await prMoviesCandidates(job)
        : job.provider === "desiserials"
          ? await desiSerialsCandidates(job)
          : WEFEED_PROVIDERS[job.provider]
            ? await weFeedCandidates(WEFEED_PROVIDERS[job.provider], job)
            : job.provider === "play4u"
              ? await paCandidates(job)
              : job.provider === "movi47"
                ? await m47Candidates(job)
                : job.provider === "4kporno"
              ? await k4Candidates(job)
              : job.provider === "pornototale"
                ? await ptCandidates(job)
                : await animeSaltCandidates(job);
  const parts = [...new Set(cands.map((c) => c.part).filter(Boolean))];
  if (parts.length > 1) {
    for (const part of parts) {
      const sub = cands.filter((c) => c.part === part);
      let partErr;
      let ok = false;
      for (const c of sub) {
        if (job.cancel) throw new core.Cancelled("cancelled");
        try {
          await downloadCandidate(job, dir, c);
          ok = true;
          break;
        } catch (e) {
          if (e instanceof core.Cancelled || job.cancel) throw e;
          partErr = e;
        }
      }
      if (!ok) throw partErr || new Error("no usable stream for " + part);
    }
    return;
  }
  let lastErr;
  for (const c of cands) {
    if (job.cancel) throw new core.Cancelled("cancelled");
    try {
      return await downloadCandidate(job, dir, c);
    } catch (e) {
      if (e instanceof core.Cancelled || job.cancel) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error("no usable stream");
}

async function downloadCandidate(job, dir, c) {
  let audios = core.pickAudios(c.audios, job.langs);
  if (job.langs.length && c.audios.length && !audios.length) {
    throw new Error("none of the chosen languages here (has " + c.audios.map((a) => a.name).join(", ") + ")");
  }
  const extraAudios = c.kind === "mp4" && (c.extraAudios || []).length && core.hasFfmpeg() ? c.extraAudios : [];
  const allLangs = c.audios.concat(extraAudios);
  const missing = allLangs.length ? job.langs.filter((l) => !allLangs.some((a) => core.langMatches(a, l.toLowerCase()))) : [];
  job.note = missing.length ? "not available: " + missing.join(", ") : "";

  const height = c.kind === "mp4" ? c.height : c.video.height;
  const tag = height ? " [" + height + "p]" : "";
  fs.mkdirSync(dir, { recursive: true });
  const partTag = c.part ? " - " + c.part : "";
  const base = path.join(dir, core.safeName(job.movie ? `${job.title}${partTag}${tag}` : `${job.title} - ${job.label}${partTag}${tag}`));
  const subs = c.subs || [];
  const muxSubs = c.kind === "mp4" && subs.length && job.subMode !== "sidecar" && core.hasFfmpeg();
  const needMux = muxSubs || extraAudios.length > 0;
  const outFile = base + (c.kind === "mp4" && (!needMux || (job.subMode === "mux_mp4" && !extraAudios.length)) ? ".mp4" : ".mkv");
  job.file = outFile;
  if (fs.existsSync(outFile)) {
    job.status = "done";
    job.pct = 100;
    job.note = "already downloaded";
    return;
  }

  job.status = "downloading";
  const progress = (doneBytes) => ({
    jobs: SEG_JOBS,
    isCancelled: () => job.cancel,
    onProgress: (p) => {
      job.pct = (100 * p.done) / p.total;
      job.speed = p.speed;
      job.bytes = doneBytes + p.bytes;
    },
  });

  if (c.kind === "mp4") {
    job.trackCount = 1 + extraAudios.length;
    job.trackNo = 1;
    job.track = "Video " + (height ? height + "p" : "mp4") + (c.audios[0] ? " (" + c.audios[0].name + ")" : "");
    job.pct = 0;
    const videoPart = needMux ? base + ".part.mp4" : outFile;
    await core.downloadFile(c.url, c.headers, videoPart, progress(0));
    let doneBytes = job.bytes;
    const extraFiles = [];
    for (let i = 0; i < extraAudios.length; i++) {
      const ea = extraAudios[i];
      job.trackNo = i + 2;
      job.track = "Audio (" + ea.name + ")";
      job.pct = 0;
      const ef = `${base}.${ea.lang}.part.mp4`;
      try {
        await core.downloadFile(ea.url, c.headers, ef, progress(doneBytes));
        doneBytes = job.bytes;
        extraFiles.push({ lang: ea.lang, name: ea.name, file: ef });
      } catch (e) {}
    }
    const subFiles = [];
    for (const s of subs) {
      const sf = `${base}.${s.lang}.srt`;
      try {
        await core.downloadTextFile(s.url, c.headers, sf);
        subFiles.push({ lang: s.lang, name: s.name, file: sf });
      } catch (e) {}
    }
    if (needMux && (extraFiles.length || (muxSubs && subFiles.length))) {
      job.status = "muxing";
      job.track = "Muxing MKV";
      const primaryAudio = c.audios[0] ? { lang: c.audios[0].lang, name: m123.namaLangFull(c.audios[0].lang.toUpperCase()) } : true;
      await core.mux(videoPart, extraFiles, outFile, primaryAudio, false, muxSubs ? subFiles : []);
    } else if (needMux) {
      fs.renameSync(videoPart, outFile.replace(/\.mkv$/, ".mp4"));
      job.file = outFile.replace(/\.mkv$/, ".mp4");
    } else if (subFiles.length && job.subMode !== "sidecar") {
      job.note = (job.note ? job.note + "; " : "") + "ffmpeg not installed: saved .srt sidecars";
    }
    job.status = "done";
    job.pct = 100;
    return;
  }

  if (!c.audios.length) audios = [];
  const tracks = [{ name: "Video " + tag, uri: c.video.uri, file: base + ".video.ts" }].concat(
    audios.map((a) => ({ ...a, file: `${base}.${a.lang}.ts` }))
  );
  job.trackCount = tracks.length;
  let doneBytes = 0;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    job.trackNo = i + 1;
    job.track = t.name;
    job.pct = 0;
    await core.downloadTrack(t.uri, c.headers, t.file, progress(doneBytes));
    doneBytes = job.bytes;
  }

  job.status = "muxing";
  job.track = "";
  const r = await core.mux(tracks[0].file, tracks.slice(1), outFile, c.video.muxedAudio, false);
  job.status = "done";
  job.pct = 100;
  if (!r.muxed) {
    job.file = dir;
    job.note = (job.note ? job.note + "; " : "") + "ffmpeg not installed: kept as .ts parts";
    job.cmd = r.cmd;
  }
}

// ---- http ----

function send(res, code, body, type) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": type || "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (d) => {
      raw += d;
      if (raw.length > 1e6) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error("bad JSON"));
      }
    });
    req.on("error", reject);
  });
}

const STATUS_TARGETS = [
  { id: "animesalt", name: "AnimeSalt", url: "https://animesalt.cx/" },
  { id: "multimovies", name: "MultiMovies", url: "https://multimovies.help/" },
  { id: "prmovies", name: "PRMovies", url: "https://prmovies.institute/" },
  { id: "desiserials", name: "DesiSerials", url: "https://www.desi-serials.to/" },
  {
    id: "123moviesfree",
    name: "123MoviesFree",
    url: "https://123moviesfree.club/en",
    headers: { Cookie: "123Movies_i18n_lang=en", "Accept-Language": "en-US,en;q=0.9" },
  },
  { id: "m2box", name: "M2Box", url: "https://m2box.org/" },
  { id: "play4u", name: "Play4u", url: "https://play4u.org/" },
  { id: "movi47", name: "Movi47", url: "https://movi47.site/home" },
  { id: "4kporno", name: "4KPorno", url: "https://www.4kporno.xxx/" },
  { id: "pornototale", name: "PornoTotale", url: "https://pornototale.com/" },
];

async function probeProvider(target) {
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const res = await core.smartFetch(target.url, {
      headers: Object.assign({ "User-Agent": m123.NAMA_UA }, target.headers || {}),
      signal: ac.signal,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const ms = Math.max(1, Date.now() - t0);
    const speedBps = Math.round((buf.length / ms) * 1000);
    return {
      id: target.id,
      name: target.name,
      url: target.url,
      ok: res.ok,
      status: res.status,
      latencyMs: ms,
      bytes: buf.length,
      speedBps,
      error: res.ok ? "" : "HTTP " + res.status,
    };
  } catch (e) {
    return {
      id: target.id,
      name: target.name,
      url: target.url,
      ok: false,
      status: 0,
      latencyMs: Date.now() - t0,
      bytes: 0,
      speedBps: 0,
      error: e.name === "AbortError" ? "timeout (8s)" : e.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function getStatus() {
  const providers = await Promise.all(STATUS_TARGETS.map(probeProvider));
  const active = jobs.filter((j) => ["starting", "downloading", "muxing"].includes(j.status));
  const summary = {
    active: active.length,
    queued: jobs.filter((j) => j.status === "queued").length,
    done: jobs.filter((j) => j.status === "done").length,
    error: jobs.filter((j) => j.status === "error").length,
    speedBps: active.reduce((s, j) => s + (j.speed || 0), 0),
  };
  return {
    uptimeSec: Math.round(process.uptime()),
    ffmpeg: core.hasFfmpeg(),
    out: defaultOut,
    jobs: summary,
    providers,
  };
}

const routes = {
  "GET /": (req, res) => send(res, 200, fs.readFileSync(path.join(__dirname, "app.html"), "utf8"), "text/html; charset=utf-8"),
  "GET /status": (req, res) => send(res, 200, fs.readFileSync(path.join(__dirname, "status.html"), "utf8"), "text/html; charset=utf-8"),
  "GET /api/info": () => ({ ffmpeg: core.hasFfmpeg(), out: defaultOut, parallel }),
  "POST /api/settings": async (req) => {
    const body = await readJson(req);
    if (body.out && String(body.out).trim()) defaultOut = String(body.out).trim();
    if (body.parallel !== undefined) parallel = Math.max(1, Math.min(10, Math.round(+body.parallel) || 1));
    pump();
    return { out: defaultOut, parallel };
  },
  "GET /api/status": () => getStatus(),
  "POST /api/series": async (req) => loadSeries((await readJson(req)).url),
  "POST /api/jobs": async (req) => ({ added: addJobs(await readJson(req)) }),
  "GET /api/jobs": () => jobs.map(({ cancel, ...j }) => j),
  "POST /api/jobs/cancel": async (req) => {
    const { id } = await readJson(req);
    for (const j of jobs) {
      if (id !== "all" && j.id !== id) continue;
      if (j.status === "queued") j.status = "cancelled";
      else if (["starting", "downloading"].includes(j.status)) j.cancel = true;
    }
    return { ok: true };
  },
  "POST /api/jobs/retry": async (req) => {
    const { id } = await readJson(req);
    for (const j of jobs) {
      if ((id === "failed" || j.id === id) && ["error", "cancelled"].includes(j.status)) {
        Object.assign(j, { status: "queued", error: "", note: "", pct: 0, cancel: false });
      }
    }
    pump();
    return { ok: true };
  },
  "POST /api/jobs/clear": () => {
    for (let i = jobs.length - 1; i >= 0; i--) if (["done", "cancelled"].includes(jobs[i].status)) jobs.splice(i, 1);
    return { ok: true };
  },
};

http
  .createServer(async (req, res) => {
    // Refuse cross-site POSTs from other pages open in the browser.
    const origin = req.headers.origin;
    if (req.method !== "GET" && origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "forbidden" });
    const route = routes[req.method + " " + req.url.split("?")[0]];
    if (!route) return send(res, 404, { error: "not found" });
    try {
      const out = await route(req, res);
      if (out !== undefined) send(res, 200, out);
    } catch (e) {
      send(res, 400, { error: e.message });
    }
  })
  .listen(PORT, HOST, () => {
    console.log(`NAMA downloader on http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
    console.log(`saving to ${DEFAULT_OUT}${core.hasFfmpeg() ? "" : "  (ffmpeg not found: pkg install ffmpeg to get .mkv files)"}`);
  });
