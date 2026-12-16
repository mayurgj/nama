// PRMovies (prmovies.institute): WordPress PsyPlay site with speedostream1.com HLS embeds.
var SITE = { name: "PRMovies", base: "https://prmovies.institute" };
var PR_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function prFetchText(url, headers) {
  return namaFetchText(url, { headers: Object.assign({ "User-Agent": PR_UA }, headers || {}) });
}

function prFetchJson(url, headers) {
  return namaFetchJson(url, { headers: Object.assign({ "User-Agent": PR_UA }, headers || {}) });
}

var PR_LANG_PATTERNS = [
  [/\bhindi\b|quality-hindi/i, { lang: "hi", name: "Hindi" }],
  [/\btamil\b|quality-tamil/i, { lang: "ta", name: "Tamil" }],
  [/\btelugu\b|quality-telugu/i, { lang: "te", name: "Telugu" }],
  [/\bmalayalam\b|quality-malayalam/i, { lang: "ml", name: "Malayalam" }],
  [/\bbengali\b|quality-bengali/i, { lang: "bn", name: "Bengali" }],
  [/\bkannada\b|quality-kannada/i, { lang: "kn", name: "Kannada" }],
  [/\bmarathi\b|quality-marathi/i, { lang: "mr", name: "Marathi" }],
  [/\bpunjabi\b|quality-punjabi/i, { lang: "pa", name: "Punjabi" }],
  [/\benglish\b|quality-english/i, { lang: "en", name: "English" }],
];

function prDecodeEntities(s) {
  return String(s || "")
    .replace(/&#(\d+);/g, function (_, n) {
      return String.fromCharCode(+n);
    })
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) {
      return String.fromCharCode(parseInt(h, 16));
    })
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function prNorm(s) {
  return prDecodeEntities(s)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Extracts the base title before "(YYYY)", "Season N", "Hindi Dubbed", etc.
function prBaseTitle(rawTitle) {
  var t = prDecodeEntities(rawTitle)
    .replace(/\(\s*\d{4}\s*\).*$/i, "")
    .replace(/\bSeason\s+\d+.*$/i, "")
    .replace(/\bS\d{1,2}\s*E\d{1,3}.*$/i, "")
    .replace(/\b(Hindi|Tamil|Telugu|Malayalam|Bengali|Dual\s+Audio)\b.*$/i, "");
  return prNorm(t);
}

function prYearOf(rawTitle) {
  var m = /\((\d{4})\)/.exec(rawTitle || "");
  return m ? m[1] : "";
}

function prHasEpisodeRange(text, ep) {
  var m = /\bEpisode\s+(\d+)\s*(?:-|to)\s*(\d+)\b/i.exec(text);
  if (m && ep >= +m[1] && ep <= +m[2]) return true;
  var m2 = new RegExp("\\b(?:Episode|Ep)\\s*0?" + ep + "\\b|\\bS\\d{1,2}\\s*E0?" + ep + "\\b", "i");
  return m2.test(text);
}

function prScorePost(post, meta) {
  var title = prDecodeEntities((post.title && post.title.rendered) || "");
  var base = prBaseTitle(title);
  if (!base) return 0;

  var candidates = [meta.title].concat(meta.altTitles || []);
  var titleScore = 0;
  for (var i = 0; i < candidates.length; i++) {
    var cand = prNorm(candidates[i]);
    if (!cand) continue;
    if (base === cand) {
      titleScore = Math.max(titleScore, i === 0 ? 100 : 90);
      break;
    }
    if (base.indexOf(cand) === 0 || cand.indexOf(base) === 0) {
      titleScore = Math.max(titleScore, 65);
    }
  }
  if (!titleScore) return 0;

  var year = prYearOf(title);
  if (meta.year && year && meta.year !== year) {
    if (Math.abs(+meta.year - +year) > 1) return 0;
  }
  var yearBonus = meta.year && year === meta.year ? 20 : 0;

  var isSeasonPost = /\bSeason\s+\d+\b|\bS\d{1,2}\s*E\d+/i.test(title);
  if (meta.type === "movie") {
    if (isSeasonPost) return 0;
    return titleScore + yearBonus;
  }

  // TV: must match season and episode.
  var seasonRe = new RegExp("\\bSeason\\s*0?" + meta.season + "\\b|\\bS0?" + meta.season + "(?=\\s*E|\\b)", "i");
  if (!seasonRe.test(title)) return 0;

  if (prHasEpisodeRange(title, meta.episode)) return titleScore + yearBonus + 100;
  // Some PRMovies series omit "Episode 1" on the first episode post.
  if (meta.episode === 1 && !/\b(?:Episode|Ep)\s*\d+/i.test(title)) return titleScore + yearBonus + 40;
  return 0;
}

function prSearchQuery(query) {
  var url = SITE.base + "/wp-json/wp/v2/posts?search=" + encodeURIComponent(query) + "&per_page=20";
  return prFetchJson(url).catch(function () {
    return [];
  });
}

function prFindPost(meta) {
  var queries = [meta.title];
  (meta.altTitles || []).slice(0, 2).forEach(function (alt) {
    if (queries.indexOf(alt) < 0) queries.push(alt);
  });

  function tryNext(idx) {
    if (idx >= queries.length) return Promise.resolve(null);
    return prSearchQuery(queries[idx]).then(function (posts) {
      var best = null;
      var bestScore = 0;
      (posts || []).forEach(function (p) {
        var s = prScorePost(p, meta);
        if (s > bestScore) {
          bestScore = s;
          best = p;
        }
      });
      if (best) return best;
      return tryNext(idx + 1);
    });
  }

  return tryNext(0);
}

function prDetectAudios(post, meta) {
  var text = prDecodeEntities((post.title && post.title.rendered) || "") + " " + (post.class_list || []).join(" ");
  var audios = [];
  var seen = {};
  PR_LANG_PATTERNS.forEach(function (pair) {
    if (pair[0].test(text) && !seen[pair[1].lang]) {
      seen[pair[1].lang] = true;
      audios.push(pair[1]);
    }
  });
  if (/\bdual\s*audio\b/i.test(text)) {
    if (!seen.hi) {
      seen.hi = true;
      audios.push({ lang: "hi", name: "Hindi" });
    }
    if (!seen.en) {
      seen.en = true;
      audios.push({ lang: "en", name: "English" });
    }
  }
  if (!audios.length && meta.originalLanguage) {
    var code = meta.originalLanguage.toLowerCase();
    var info = NAMA_LANGS[code] && NAMA_LANG_INFO[NAMA_LANGS[code]];
    audios.push({ lang: code, name: info ? info[1] : code });
  }
  return audios;
}

function prExtractEmbeds(html) {
  var scope = html;
  var idx = html.indexOf('id="content-embed"');
  if (idx >= 0) {
    var end = html.indexOf('id="comment-area"', idx);
    scope = end > idx ? html.slice(idx, end) : html.slice(idx);
  }
  var re = /<iframe[^>]+src=["']([^"']+)["']/gi;
  var out = [];
  var seen = {};
  var m;
  while ((m = re.exec(scope))) {
    var u = m[1];
    if (u.indexOf("//") === 0) u = "https:" + u;
    if (!/^https?:\/\//i.test(u)) continue;
    if (/youtube\.com|youtu\.be|googletagmanager/i.test(u)) continue;
    if (seen[u]) continue;
    seen[u] = true;
    out.push(u);
  }
  return out;
}

function prUnpack(html) {
  var m = /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([^']+)'\.split\('\|'\)/.exec(html);
  if (!m) return html;
  var p = m[1];
  var a = +m[2];
  var c = +m[3];
  var k = m[4].split("|");
  function enc(n) {
    return (n < a ? "" : enc(parseInt(n / a, 10))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36));
  }
  var dict = {};
  while (c--) dict[enc(c)] = k[c] || enc(c);
  return p.replace(/\b\w+\b/g, function (w) {
    return dict[w] || w;
  });
}

function prResolveEmbed(embedUrl, meta, audios) {
  var origin = namaOrigin(embedUrl);
  var host = namaHost(embedUrl);
  var embHeaders = { Referer: origin + "/", Origin: origin, "User-Agent": NAMA_UA };
  return prFetchText(embedUrl, { Referer: SITE.base + "/" })
    .then(function (html) {
      var text = /sources\s*:\s*\[/.test(html) ? html : prUnpack(html);
      var m = /file\s*:\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i.exec(text);
      if (!m) throw new Error("no m3u8 source in " + host);
      var masterUrl = m[1];
      return namaFetchText(masterUrl, { headers: embHeaders }).then(function (m3u8) {
        var parsed = fpParseMaster(m3u8, masterUrl);
        if (!parsed.variants.length) {
          return [namaFormatStream({ site: SITE, meta: meta, host: host, audios: audios, headers: embHeaders }, masterUrl, [0], "")];
        }
        var variants = parsed.variants.slice().sort(function (a, b) {
          return b.height - a.height;
        });
        var wanted = variants.filter(function (v) {
          return v.height >= 480;
        });
        if (!wanted.length) wanted = [variants[0]];
        if (PER_RES_MODE === "master") {
          return [namaFormatStream({ site: SITE, meta: meta, host: host, audios: audios, headers: embHeaders }, masterUrl, [wanted[0].height], wanted[0].inf)];
        }
        return wanted.map(function (v) {
          var url = "data:application/vnd.apple.mpegurl;base64," + namaBase64(fpBuildPlaylist(parsed, v));
          return namaFormatStream({ site: SITE, meta: meta, host: host, audios: audios, headers: embHeaders }, url, [v.height], v.inf);
        });
      });
    })
    .catch(function (e) {
      console.log("[PRMovies] " + host + ": " + e.message);
      return [];
    });
}

function getStreams(tmdbId, mediaType, season, episode) {
  return tmdbMeta(tmdbId, mediaType, season, episode)
    .then(function (meta) {
      return prFindPost(meta).then(function (post) {
        if (!post) return [];
        var audios = prDetectAudios(post, meta);
        return prFetchText(post.link).then(function (html) {
          var embeds = prExtractEmbeds(html);
          if (!embeds.length) return [];
          return Promise.all(
            embeds.map(function (u) {
              return prResolveEmbed(u, meta, audios);
            })
          ).then(function (groups) {
            var all = [];
            var seenHeight = {};
            groups.forEach(function (g) {
              g.forEach(function (st) {
                var key = st._height + "|" + (st.headers && st.headers.Referer);
                if (!seenHeight[key]) {
                  seenHeight[key] = true;
                  all.push(st);
                }
              });
            });
            return namaSortStreams(all);
          });
        });
      });
    })
    .catch(function (e) {
      console.log("[PRMovies] " + e.message);
      return [];
    });
}
