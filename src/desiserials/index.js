// DesiSerials (desi-serials.to): Indian TV serials via tvarticles.org -> flow.tvlogy.to HLS.
var SITE = { name: "DesiSerials", base: "https://www.desi-serials.to" };
var DS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

var DS_MONTHS = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};

function dsFetchText(url, headers) {
  return namaFetchText(url, { headers: Object.assign({ "User-Agent": DS_UA }, headers || {}) });
}

function dsDecodeEntities(s) {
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
    .replace(/&ndash;|&#8211;/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function dsNorm(s) {
  return dsDecodeEntities(s)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Hermes-safe base64 decoder for ASCII JS payloads.
function dsB64Decode(str) {
  str = String(str || "").replace(/[^A-Za-z0-9+\/=]/g, "");
  var out = "";
  for (var i = 0; i < str.length; i += 4) {
    var a = NAMA_B64.indexOf(str.charAt(i));
    var b = NAMA_B64.indexOf(str.charAt(i + 1));
    var c = NAMA_B64.indexOf(str.charAt(i + 2));
    var d = NAMA_B64.indexOf(str.charAt(i + 3));
    var n = (a << 18) | (b << 12) | ((c > 0 ? c : 0) << 6) | (d > 0 ? d : 0);
    out += String.fromCharCode((n >> 16) & 255);
    if (str.charAt(i + 2) !== "=" && c >= 0) out += String.fromCharCode((n >> 8) & 255);
    if (str.charAt(i + 3) !== "=" && d >= 0) out += String.fromCharCode(n & 255);
  }
  return out;
}

function dsUnpack(code) {
  var m = /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([^']+)'\.split\('\|'\)/.exec(code);
  if (!m) return code;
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

function dsParseDate(text) {
  var m = /(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})/i.exec(text || "");
  if (!m) return "";
  var day = m[1].length < 2 ? "0" + m[1] : m[1];
  var mon = DS_MONTHS[m[2].toLowerCase()];
  return m[3] + "-" + mon + "-" + day;
}

function dsParseShowPage(html) {
  var re = /<a[^>]+href=["'](https:\/\/www\.desi-serials\.to\/[^"']+watch-online\/\d+\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
  var eps = [];
  var seen = {};
  var m;
  while ((m = re.exec(html))) {
    var url = m[1];
    if (seen[url]) continue;
    seen[url] = true;
    var title = dsDecodeEntities(m[2].replace(/<[^>]+>/g, ""));
    if (!title || /\b(?:promo|precap|teaser|spoiler|written\s+update)\b/i.test(url + " " + title)) continue;
    eps.push({ url: url, title: title, date: dsParseDate(title) });
  }
  var maxPage = 1;
  var pre = /\/page\/(\d+)\//gi;
  var pm;
  while ((pm = pre.exec(html))) {
    var p = +pm[1];
    if (p > maxPage) maxPage = p;
  }
  return { eps: eps, maxPage: maxPage };
}

function dsPageUrl(showUrl, page) {
  var base = showUrl.replace(/\/page\/\d+\/?$/i, "/").replace(/\/?$/, "/");
  return page <= 1 ? base : base + "page/" + page + "/";
}

function dsListShowEpisodes(showUrl) {
  return dsFetchText(showUrl).then(function (html) {
    return dsParseShowPage(html).eps;
  });
}

function dsListAllEpisodes(showUrl, concurrency) {
  concurrency = concurrency || 12;
  return dsFetchText(showUrl).then(function (html) {
    var first = dsParseShowPage(html);
    if (first.maxPage <= 1) return first.eps;
    var pages = [];
    for (var p = 2; p <= first.maxPage; p++) pages.push(p);
    var results = new Array(first.maxPage + 1);
    results[1] = first.eps;
    var idx = 0;
    function nextBatch() {
      if (idx >= pages.length) {
        var all = [];
        for (var k = 1; k <= first.maxPage; k++) {
          if (results[k]) all = all.concat(results[k]);
        }
        return Promise.resolve(all);
      }
      var batch = pages.slice(idx, idx + concurrency);
      idx += concurrency;
      return Promise.all(
        batch.map(function (p) {
          return dsFetchText(dsPageUrl(showUrl, p))
            .then(function (phtml) {
              results[p] = dsParseShowPage(phtml).eps;
            })
            .catch(function () {
              results[p] = [];
            });
        })
      ).then(nextBatch);
    }
    return nextBatch();
  });
}

function dsFindEpisodeByDate(showUrl, airDate) {
  return dsFetchText(showUrl).then(function (html) {
    var first = dsParseShowPage(html);
    var hit = first.eps.filter(function (x) {
      return x.date === airDate;
    })[0];
    if (hit || !airDate || first.maxPage <= 1) return hit || null;

    function search(lo, hi) {
      if (lo > hi) return Promise.resolve(null);
      var mid = Math.floor((lo + hi) / 2);
      return dsFetchText(dsPageUrl(showUrl, mid)).then(function (phtml) {
        var eps = dsParseShowPage(phtml).eps;
        var found = eps.filter(function (x) {
          return x.date === airDate;
        })[0];
        if (found) return found;
        var dates = eps
          .map(function (x) {
            return x.date;
          })
          .filter(Boolean);
        if (!dates.length) return null;
        var newest = dates[0];
        var oldest = dates[dates.length - 1];
        if (airDate > newest) return search(lo, mid - 1);
        if (airDate < oldest) return search(mid + 1, hi);
        return null;
      });
    }
    return search(2, first.maxPage);
  });
}

function dsFindShowUrl(meta) {
  return dsFetchText(SITE.base + "/").then(function (html) {
    var re = /<a[^>]+href=["'](https:\/\/www\.desi-serials\.to\/watch-online\/[^"']+)["'][^>]*>([^<]+)<\/a>/gi;
    var candidates = [meta.title].concat(meta.altTitles || []).map(dsNorm).filter(Boolean);
    var best = "";
    var bestScore = 0;
    var m;
    while ((m = re.exec(html))) {
      var name = dsNorm(m[2]);
      if (!name) continue;
      for (var i = 0; i < candidates.length; i++) {
        var score = name === candidates[i] ? 100 - i : name.indexOf(candidates[i]) === 0 ? 60 - i : 0;
        if (score > bestScore) {
          bestScore = score;
          best = m[1];
        }
      }
    }
    return best;
  });
}

function dsExtractTvArticles(html) {
  var re = /<a[^>]+href=["'](https?:\/\/tvarticles\.org\/vidd+\.php\?id=\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  var out = [];
  var seen = {};
  var m;
  while ((m = re.exec(html))) {
    if (seen[m[1]]) continue;
    seen[m[1]] = true;
    var text = dsDecodeEntities(m[2].replace(/<[^>]+>/g, ""));
    var pm = /\bPart\s*(\d+)\b/i.exec(text);
    out.push({ url: m[1], part: pm ? "Part " + pm[1] : "" });
  }
  return out;
}

function dsResolveTvlogy(embedUrl, meta, part) {
  var origin = namaOrigin(embedUrl);
  var host = namaHost(embedUrl);
  var server = part ? host + " • " + part : host;
  var headers = { Referer: origin + "/", Origin: origin, "User-Agent": DS_UA };
  return dsFetchText(embedUrl, { Referer: "https://tvarticles.org/" })
    .then(function (html) {
      var m = /JuicyCodes\.Run\(([\s\S]*?)\);/.exec(html);
      if (!m) throw new Error("no JuicyCodes payload");
      var joined = m[1].replace(/["']\s*\+\s*["']/g, "").replace(/^["']|["']$/g, "");
      var unpacked = dsUnpack(dsB64Decode(joined));
      var sm = /"file"\s*:\s*"(https?:\/\/[^"]+\.m3u8[^"]*)"/i.exec(unpacked);
      if (!sm) throw new Error("no m3u8 in JuicyCodes");
      var masterUrl = sm[1];
      return dsFetchText(masterUrl, headers).then(function (m3u8) {
        var parsed = fpParseMaster(m3u8, masterUrl);
        var audios = [{ lang: "hi", name: "Hindi" }];
        if (!parsed.variants.length) {
          return [namaFormatStream({ site: SITE, meta: meta, host: host, server: server, audios: audios, headers: headers }, masterUrl, [0], "")];
        }
        var variants = parsed.variants.slice().sort(function (a, b) {
          return b.height - a.height;
        });
        if (PER_RES_MODE === "master") {
          return [namaFormatStream({ site: SITE, meta: meta, host: host, server: server, audios: audios, headers: headers }, masterUrl, [variants[0].height], variants[0].inf)];
        }
        return variants.map(function (v) {
          var url = "data:application/vnd.apple.mpegurl;base64," + namaBase64(fpBuildPlaylist(parsed, v));
          return namaFormatStream({ site: SITE, meta: meta, host: host, server: server, audios: audios, headers: headers }, url, [v.height], v.inf);
        });
      });
    })
    .catch(function (e) {
      console.log("[DesiSerials] " + server + ": " + e.message);
      return [];
    });
}

function dsResolveEpisodeUrl(epUrl, meta) {
  return dsFetchText(epUrl).then(function (html) {
    var links = dsExtractTvArticles(html);
    if (!links.length) return [];
    return Promise.all(
      links.map(function (item) {
        return dsFetchText(item.url, { Referer: SITE.base + "/" })
          .then(function (phtml) {
            var m = /<iframe[^>]+src=["'](https?:\/\/flow\.tvlogy\.to\/[^"']+)["']/i.exec(phtml);
            return m ? { url: m[1], part: item.part } : null;
          })
          .catch(function () {
            return null;
          });
      })
    ).then(function (embeds) {
      var seenId = {};
      var unique = [];
      embeds.forEach(function (e) {
        if (!e) return;
        var idm = /\/([^\/]+)\/?$/.exec(e.url);
        var key = (idm ? idm[1] : e.url) + "|" + e.part;
        if (!seenId[key]) {
          seenId[key] = true;
          unique.push(e);
        }
      });
      return Promise.all(
        unique.map(function (e) {
          return dsResolveTvlogy(e.url, meta, e.part);
        })
      ).then(function (groups) {
        var all = [];
        groups.forEach(function (g) {
          g.forEach(function (st) {
            all.push(st);
          });
        });
        return namaSortStreams(all);
      });
    });
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  if (mediaType !== "tv") return Promise.resolve([]);
  return tmdbMeta(tmdbId, mediaType, season, episode)
    .then(function (meta) {
      return tmdbGet("/tv/" + meta.tmdbId + "/season/" + season + "/episode/" + episode)
        .then(function (ep) {
          return ep.air_date || "";
        })
        .catch(function () {
          return "";
        })
        .then(function (airDate) {
          return dsFindShowUrl(meta).then(function (showUrl) {
            if (!showUrl) return [];
            return dsFindEpisodeByDate(showUrl, airDate).then(function (match) {
              if (!match) return [];
              return dsResolveEpisodeUrl(match.url, meta);
            });
          });
        });
    })
    .catch(function (e) {
      console.log("[DesiSerials] " + e.message);
      return [];
    });
}
