// Shared download core for scripts/download.js (CLI) and scripts/server.js (web app).
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const { spawn, spawnSync } = require("child_process");

// Providers the downloader supports, in the order they are tried.
const PROVIDERS = { animesalt: "AnimeSalt", multimovies: "MultiMovies", prmovies: "PRMovies", desiserials: "DesiSerials", "123moviesfree": "123MoviesFree", m2box: "M2Box", play4u: "Play4u", movi47: "Movi47", "4kporno": "4KPorno", pornototale: "PornoTotale" };

function bundlePath(provider) {
  return path.join(__dirname, "..", "..", "providers", provider + ".js");
}

// Normalises language codes and names ("hin", "hi", "Hindi") to one key, using the
// bundle's own table once a bundle is loaded.
let langCode = (x) => String(x.lang || x.name || "").toLowerCase();
let langInfo = {};

// Runs the bundle in its own context so its internals (tmdbMeta, toroAllEpisodes,
// fpGetMasterUrl, ...) are reachable, not only getStreams.
function loadBundle({ provider = "animesalt", needTmdb = true } = {}) {
  if (!PROVIDERS[provider]) throw new Error("unknown provider " + provider + " (use " + Object.keys(PROVIDERS).join(" or ") + ")");
  const file = bundlePath(provider);
  if (!fs.existsSync(file)) throw new Error("missing " + file + ": run build.py first");
  // The bundle's console.log lines ("[MultiMovies] Vidbolt: HTTP 403 …") are also kept in
  // ctx.logs, so callers can say why a lookup found nothing.
  const logs = [];
  const log = (...a) => {
    logs.push(a.join(" "));
    if (logs.length > 200) logs.splice(0, logs.length - 200);
    console.log(...a);
  };
  const cons = Object.assign(Object.create(console), { log, warn: log, error: log });
  const ctx = vm.createContext({ fetch: smartFetch, console: cons, setTimeout, clearTimeout, URL, AbortController, TextDecoder, TextEncoder });
  ctx.global = ctx;
  ctx.logs = logs;
  vm.runInContext(fs.readFileSync(file, "utf8"), ctx, { filename: file });
  if (needTmdb && /PUT_YOUR_TMDB_API_KEY_HERE/.test(ctx.TMDB_API_KEY)) throw new Error("bundle has no TMDB key: rebuild with NAMA_TMDB_KEY set");
  ctx.providerId = provider;
  ctx.providerName = PROVIDERS[provider];
  if (typeof ctx.namaLangCode === "function") langCode = (x) => ctx.namaLangCode(x);
  if (ctx.NAMA_LANG_INFO) langInfo = ctx.NAMA_LANG_INFO;
  return ctx;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Node's undici fetch can get HTTP 403 from Cloudflare (e.g. embed.vidrift.net) while
// Node's built-in http/https (HTTP/1.1) succeeds. Used as a fallback on 403.
function httpRequest(url, opts = {}, hops = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      u,
      { method: opts.method || "GET", headers: opts.headers || {}, signal: opts.signal, agent: false },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops > 0) {
          res.resume();
          const next = new URL(res.headers.location, u).href;
          const nextOpts = res.statusCode === 303 ? { ...opts, method: "GET", body: undefined } : opts;
          return resolve(httpRequest(next, nextOpts, hops - 1));
        }
        const readAll = () =>
          new Promise((resBuf, rejBuf) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resBuf(Buffer.concat(chunks)));
            res.on("error", rejBuf);
          });
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          url: u.href,
          headers: { get: (k) => res.headers[String(k).toLowerCase()] ?? null },
          body: res,
          arrayBuffer: () => readAll().then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)),
          text: () => readAll().then((b) => b.toString("utf8")),
          json: () => readAll().then((b) => JSON.parse(b.toString("utf8"))),
        });
      }
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function smartFetch(url, opts = {}) {
  try {
    const res = await fetch(url, opts);
    if (res.status !== 403 || !/^https?:\/\//i.test(url)) return res;
    if (res.body && typeof res.body.cancel === "function") res.body.cancel().catch(() => {});
    return httpRequest(url, opts);
  } catch (e) {
    if (!/^https?:\/\//i.test(url)) throw e;
    return httpRequest(url, opts);
  }
}

async function get(url, headers, asBuffer, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 60000);
      const res = await smartFetch(url, { headers, signal: ctl.signal }).finally(() => clearTimeout(timer));
      if (!res.ok) throw new Error("HTTP " + res.status);
      return asBuffer ? Buffer.from(await res.arrayBuffer()) : await res.text();
    } catch (e) {
      if (i >= tries) throw new Error(e.message + " for " + url.slice(0, 80));
      await sleep(1000 * 2 ** (i - 1));
    }
  }
}

function attr(line, name) {
  const m = new RegExp("[:,]" + name + '=("([^"]*)"|[^,]*)').exec(line);
  return m ? (m[2] !== undefined ? m[2] : m[1]) : "";
}

// Media playlist → segments (with their AES-128 key, if any) and the fMP4 init segment.
function segmentsOf(playlist, baseUrl) {
  const segs = [];
  let dur = 0;
  let key = null;
  let map = "";
  let seq = 0;
  for (const line of playlist.split(/\r?\n/)) {
    const l = line.trim();
    if (l.startsWith("#EXT-X-MEDIA-SEQUENCE:")) seq = parseInt(l.slice(22)) || 0;
    else if (l.startsWith("#EXT-X-KEY:")) {
      const method = attr(l, "METHOD");
      if (method === "NONE") key = null;
      else if (method === "AES-128") key = { uri: new URL(attr(l, "URI"), baseUrl).href, iv: attr(l, "IV") };
      else throw new Error("encrypted playlist (" + method + ") is not supported");
    } else if (l.startsWith("#EXT-X-MAP:")) map = new URL(attr(l, "URI"), baseUrl).href;
    else if (l.startsWith("#EXTINF:")) dur += parseFloat(l.slice(8)) || 0;
    else if (l && !l.startsWith("#")) segs.push({ url: new URL(l, baseUrl).href, key, seq: seq + segs.length });
  }
  return { segs, dur, map };
}

function ivFor(seg) {
  if (seg.key.iv) return Buffer.from(seg.key.iv.replace(/^0x/i, "").padStart(32, "0"), "hex");
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(seg.seq >>> 0, 12);
  return iv;
}

class Cancelled extends Error {}

// Downloads one HLS media playlist into a single file (MPEG-TS, or fMP4 when the playlist
// has an init segment). Resumable: progress is kept in <file>.state, and a re-run with the
// same playlist continues from there.
// onProgress({ done, total, bytes, speed, seconds }); isCancelled() is checked between batches.
async function downloadTrack(playlistUrl, headers, file, opts = {}) {
  const jobs = opts.jobs || 8;
  const onProgress = opts.onProgress || (() => {});
  const isCancelled = opts.isCancelled || (() => false);
  const { segs, dur, map } = segmentsOf(await get(playlistUrl, headers), playlistUrl);
  if (!segs.length) throw new Error("empty playlist");
  const state = file + ".state";
  let done = 0;
  if (fs.existsSync(file) && fs.existsSync(state)) {
    const s = JSON.parse(fs.readFileSync(state, "utf8"));
    if (s.total === segs.length) {
      done = s.done;
      fs.truncateSync(file, s.bytes); // drop a partly written batch
    }
  } else if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    onProgress({ done: segs.length, total: segs.length, bytes: fs.statSync(file).size, speed: 0, seconds: dur });
    return file; // finished earlier
  }
  if (!done) fs.writeFileSync(file, map ? await get(map, headers, true) : "");
  let bytes = fs.statSync(file).size;
  const t0 = Date.now();
  let got = 0;
  const keys = {};
  const decrypt = async (seg, buf) => {
    if (!seg.key) return buf;
    keys[seg.key.uri] = keys[seg.key.uri] || get(seg.key.uri, headers, true);
    const d = crypto.createDecipheriv("aes-128-cbc", await keys[seg.key.uri], ivFor(seg));
    return Buffer.concat([d.update(buf), d.final()]);
  };
  const report = () =>
    onProgress({ done, total: segs.length, bytes, speed: got / Math.max(1, (Date.now() - t0) / 1000), seconds: dur });
  const fd = fs.openSync(file, "a");
  try {
    while (done < segs.length) {
      if (isCancelled()) throw new Cancelled("cancelled");
      const batch = segs.slice(done, done + jobs);
      const bufs = await Promise.all(batch.map(async (s) => decrypt(s, await get(s.url, headers, true))));
      for (const b of bufs) {
        if (!map && b[0] !== 0x47) throw new Error("segment is not MPEG-TS (first byte 0x" + b[0].toString(16) + ")");
        fs.writeSync(fd, b);
        bytes += b.length;
        got += b.length;
      }
      done += batch.length;
      fs.writeFileSync(state, JSON.stringify({ total: segs.length, done, bytes }));
      report();
    }
  } finally {
    fs.closeSync(fd);
  }
  report();
  fs.unlinkSync(state);
  return file;
}

// Downloads a plain file (an .mp4 stream) with HTTP Range resume: the partial download is
// kept as <file>.part and continued on a re-run. Same callbacks as downloadTrack.
async function downloadFile(url, headers, file, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const isCancelled = opts.isCancelled || (() => false);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    const size = fs.statSync(file).size;
    onProgress({ done: size, total: size, bytes: size, speed: 0, seconds: 0 });
    return file;
  }
  const part = file + ".part";
  const t0 = Date.now();
  let got = 0;
  let total = 0;
  for (let attempt = 1; ; attempt++) {
    let bytes = fs.existsSync(part) ? fs.statSync(part).size : 0;
    try {
      const res = await smartFetch(url, { headers: Object.assign({}, headers, bytes ? { Range: "bytes=" + bytes + "-" } : {}) });
      if (res.status === 416 && bytes) break; // already complete
      if (!res.ok) throw new Error("HTTP " + res.status);
      const range = /\/(\d+)\s*$/.exec(res.headers.get("content-range") || "");
      if (res.status === 200) bytes = 0; // the server ignored Range: start over
      total = range ? +range[1] : bytes + (+res.headers.get("content-length") || 0);
      const type = res.headers.get("content-type") || "";
      if (/text\/html|json/.test(type)) throw new Error("got " + type + " instead of video");
      const fd = fs.openSync(part, bytes ? "a" : "w");
      try {
        for await (const chunk of res.body) {
          if (isCancelled()) throw new Cancelled("cancelled");
          fs.writeSync(fd, chunk);
          bytes += chunk.length;
          got += chunk.length;
          onProgress({ done: bytes, total: total || bytes, bytes, speed: got / Math.max(1, (Date.now() - t0) / 1000), seconds: 0 });
        }
      } finally {
        fs.closeSync(fd);
      }
      if (total && bytes < total) throw new Error("connection closed at " + bytes + " of " + total + " bytes");
      break;
    } catch (e) {
      if (e instanceof Cancelled || attempt >= 6) throw e;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
  fs.renameSync(part, file);
  return file;
}

// ---- streams returned by a provider's getStreams ----

// A master playlist → its best video variant and its separate audio renditions.
function parseMasterText(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const audios = [];
  let video = null;
  const abs = (u) => (baseUrl ? new URL(u, baseUrl).href : u);
  lines.forEach((l, i) => {
    if (l.startsWith("#EXT-X-MEDIA:") && attr(l, "TYPE") === "AUDIO" && attr(l, "URI"))
      audios.push({ lang: attr(l, "LANGUAGE").toLowerCase() || "und", name: attr(l, "NAME") || "Audio", uri: abs(attr(l, "URI")) });
    if (l.startsWith("#EXT-X-STREAM-INF:")) {
      const h = +(/RESOLUTION=\d+x(\d+)/.exec(l) || [])[1] || 0;
      if (!video || h > video.height) video = { height: h, uri: abs((lines[i + 1] || "").trim()), muxedAudio: !attr(l, "AUDIO") };
    }
  });
  return { video, audios };
}

// What to download for one stream:
//   { kind: "hls", video: { height, uri, muxedAudio }, audios: [{ lang, name, uri }] }
//   { kind: "mp4", url, height, audios: [{ lang, name }] }
async function streamParts(stream) {
  const headers = stream.headers || {};
  if (stream.type === "mp4") {
    const h = stream._height || parseInt(stream.name, 10) || 0;
    return { kind: "mp4", url: stream.url, height: h, audios: (stream._langs || []).map((c) => ({ lang: c.toLowerCase(), name: c })) };
  }
  let text;
  let base = "";
  if (/^data:/.test(stream.url)) text = Buffer.from(stream.url.split("base64,")[1] || "", "base64").toString("utf8");
  else {
    base = stream.url;
    text = await get(stream.url, headers);
  }
  if (!/#EXT-X-STREAM-INF/.test(text)) {
    // Already a media playlist: video with its audio muxed in.
    if (!base) throw new Error("embedded playlist has no variants");
    return { kind: "hls", video: { height: stream._height || 0, uri: base, muxedAudio: true }, audios: [] };
  }
  const m = parseMasterText(text, base);
  if (!m.video) throw new Error("no video variant");
  if (!m.video.height) m.video.height = stream._height || 0;
  return { kind: "hls", video: m.video, audios: m.audios };
}

// Streams ordered for download: closest to the wanted height, then more audio languages.
// Each item is { stream, parts }; streams whose playlist can't be read are dropped.
async function rankStreams(streams, quality) {
  const out = [];
  for (const s of streams) {
    try {
      out.push({ stream: s, parts: await streamParts(s) });
    } catch (e) {
      // unusable stream, skip it
    }
  }
  const height = (c) => (c.parts.kind === "mp4" ? c.parts.height : c.parts.video.height);
  return out.sort((a, b) => {
    const da = Math.abs(height(a) - quality), db = Math.abs(height(b) - quality);
    const hls = (c) => (c.parts.kind === "hls" ? 0 : 1);
    return da - db || height(b) - height(a) || b.parts.audios.length - a.parts.audios.length || hls(a) - hls(b);
  });
}

// Matches "hin", "hi" or "hindi" against a track { lang, name }.
function langMatches(track, want) {
  const name = String(track.name || "").toLowerCase();
  const lang = String(track.lang || "").toLowerCase();
  if (lang === want || lang.slice(0, 2) === want || name === want || name.startsWith(want)) return true;
  const w = langCode({ lang: want, name: want });
  return !!w && w !== "UND" && langCode(track) === w;
}

// Keeps the wanted languages in the order asked for (first = default track); all when none asked.
function pickAudios(audios, langs) {
  if (!langs || !langs.length) return audios;
  const out = [];
  for (const w of langs) for (const a of audios) if (langMatches(a, w.toLowerCase()) && !out.includes(a)) out.push(a);
  return out;
}

let ffmpegCache;
function hasFfmpeg() {
  if (ffmpegCache === undefined) {
    const r = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
    ffmpegCache = r.status === 0 && /^ffmpeg version/.test(r.stdout || "");
  }
  return ffmpegCache;
}

async function downloadTextFile(url, headers, file) {
  const text = await get(url, headers);
  fs.writeFileSync(file, text, "utf8");
  return file;
}

// Matroska language tags are ISO 639-2: "hi" → "hin", "ja" → "jpn".
function lang3(track) {
  if (/^[a-z]{3}$/.test(track.lang || "")) return track.lang;
  const info = langInfo[langCode(track)];
  return info ? info[0].toLowerCase() : track.lang || "und";
}

function muxArgs(videoFile, audioFiles, outFile, muxedAudio, subFiles = []) {
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-i", videoFile];
  audioFiles.forEach((a) => args.push("-i", a.file));
  subFiles.forEach((s) => args.push("-i", s.file));
  args.push("-map", "0:v", "-disposition:v:0", "default");
  if (muxedAudio && (!audioFiles.length || typeof muxedAudio === "object")) {
    args.push("-map", "0:a?");
    if (typeof muxedAudio === "object" && muxedAudio.lang) {
      args.push("-metadata:s:a:0", "language=" + lang3(muxedAudio), "-metadata:s:a:0", "title=" + (muxedAudio.name || muxedAudio.lang));
    }
    args.push("-disposition:a:0", "default");
  }
  const aOffset = typeof muxedAudio === "object" ? 1 : 0;
  audioFiles.forEach((a, i) => {
    const idx = i + aOffset;
    args.push("-map", i + 1 + ":a");
    args.push("-metadata:s:a:" + idx, "language=" + lang3(a), "-metadata:s:a:" + idx, "title=" + a.name);
    args.push("-disposition:a:" + idx, idx === 0 ? "default" : "0");
  });
  subFiles.forEach((s, i) => {
    args.push("-map", 1 + audioFiles.length + i + ":s");
    args.push("-metadata:s:s:" + i, "language=" + lang3(s), "-metadata:s:s:" + i, "title=" + s.name);
    args.push("-disposition:s:" + i, "0");
  });
  if (/\.mp4$/i.test(outFile) && subFiles.length) args.push("-c:v", "copy", "-c:a", "copy", "-c:s", "mov_text", outFile);
  else args.push("-c", "copy", outFile);
  return args;
}

const quote = (s) => (/^[\w.\/:=-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");

// Muxes into outFile with ffmpeg (stream copy) and deletes the parts unless keep.
// Without ffmpeg: resolves { muxed: false, cmd } and the parts stay.
function mux(videoFile, audioFiles, outFile, muxedAudio, keep, subFiles = []) {
  const args = muxArgs(videoFile, audioFiles, outFile, muxedAudio, subFiles);
  const cmd = "ffmpeg " + args.map(quote).join(" ");
  if (!hasFfmpeg()) return Promise.resolve({ muxed: false, cmd });
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error("ffmpeg failed: " + err.trim().slice(-300)));
      if (!keep) [videoFile, ...audioFiles.map((a) => a.file), ...subFiles.map((s) => s.file)].forEach((f) => fs.rmSync(f, { force: true }));
      resolve({ muxed: true, cmd });
    });
  });
}

function safeName(s) {
  return String(s).replace(/[\/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

module.exports = {
  PROVIDERS,
  loadBundle,
  smartFetch,
  get,
  segmentsOf,
  downloadTrack,
  downloadFile,
  downloadTextFile,
  parseMasterText,
  streamParts,
  rankStreams,
  Cancelled,
  langMatches,
  pickAudios,
  hasFfmpeg,
  muxArgs,
  mux,
  quote,
  safeName,
};
