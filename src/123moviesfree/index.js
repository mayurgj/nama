// 123MoviesFree (123moviesfree.club/en): WeFeed / aoneroom MP4 streams with X-Request-Lang=en.
var SITE = { name: "123MoviesFree", base: "https://123moviesfree.club/en" };
var M123_ORIGIN = "https://123moviesfree.club";
var M123_API = "https://h5-api.aoneroom.com";
var M123_TOKEN_TTL_MS = 30 * 60 * 1000;
var m123TokenCache = { token: "", expiresAt: 0 };

// Pure-JS RFC 1321 MD5 for X-Client-Token (Hermes has no Node crypto).
function m123Md5(str) {
  function rl(v, s) {
    return (v << s) | (v >>> (32 - s));
  }
  function add(x, y) {
    var l = (x & 0xffff) + (y & 0xffff);
    var m = (x >> 16) + (y >> 16) + (l >> 16);
    return (m << 16) | (l & 0xffff);
  }
  function cmn(q, a, b, x, s, t) {
    return add(rl(add(add(a, q), add(x, t)), s), b);
  }
  function ff(a, b, c, d, x, s, t) {
    return cmn((b & c) | (~b & d), a, b, x, s, t);
  }
  function gg(a, b, c, d, x, s, t) {
    return cmn((b & d) | (c & ~d), a, b, x, s, t);
  }
  function hh(a, b, c, d, x, s, t) {
    return cmn(b ^ c ^ d, a, b, x, s, t);
  }
  function ii(a, b, c, d, x, s, t) {
    return cmn(c ^ (b | ~d), a, b, x, s, t);
  }
  var n = str.length;
  var words = [];
  for (var i = 0; i < n; i++) {
    words[i >> 2] = (words[i >> 2] || 0) | ((str.charCodeAt(i) & 0xff) << ((i % 4) * 8));
  }
  words[n >> 2] = (words[n >> 2] || 0) | (0x80 << ((n % 4) * 8));
  var len = (((n + 8) >>> 6) + 1) * 16;
  while (words.length < len) words.push(0);
  words[len - 2] = n * 8;
  var a = 1732584193;
  var b = -271733879;
  var c = -1732584194;
  var d = 271733878;
  for (var k = 0; k < len; k += 16) {
    var oa = a, ob = b, oc = c, od = d;
    a = ff(a, b, c, d, words[k + 0], 7, -680876936);
    d = ff(d, a, b, c, words[k + 1], 12, -389564586);
    c = ff(c, d, a, b, words[k + 2], 17, 606105819);
    b = ff(b, c, d, a, words[k + 3], 22, -1044525330);
    a = ff(a, b, c, d, words[k + 4], 7, -176418897);
    d = ff(d, a, b, c, words[k + 5], 12, 1200080426);
    c = ff(c, d, a, b, words[k + 6], 17, -1473231341);
    b = ff(b, c, d, a, words[k + 7], 22, -45705983);
    a = ff(a, b, c, d, words[k + 8], 7, 1770035416);
    d = ff(d, a, b, c, words[k + 9], 12, -1958414417);
    c = ff(c, d, a, b, words[k + 10], 17, -42063);
    b = ff(b, c, d, a, words[k + 11], 22, -1990404162);
    a = ff(a, b, c, d, words[k + 12], 7, 1804603682);
    d = ff(d, a, b, c, words[k + 13], 12, -40341101);
    c = ff(c, d, a, b, words[k + 14], 17, -1502002290);
    b = ff(b, c, d, a, words[k + 15], 22, 1236535329);
    a = gg(a, b, c, d, words[k + 1], 5, -165796510);
    d = gg(d, a, b, c, words[k + 6], 9, -1069501632);
    c = gg(c, d, a, b, words[k + 11], 14, 643717713);
    b = gg(b, c, d, a, words[k + 0], 20, -373897302);
    a = gg(a, b, c, d, words[k + 5], 5, -701558691);
    d = gg(d, a, b, c, words[k + 10], 9, 38016083);
    c = gg(c, d, a, b, words[k + 15], 14, -660478335);
    b = gg(b, c, d, a, words[k + 4], 20, -405537848);
    a = gg(a, b, c, d, words[k + 9], 5, 568446438);
    d = gg(d, a, b, c, words[k + 14], 9, -1019803690);
    c = gg(c, d, a, b, words[k + 3], 14, -187363961);
    b = gg(b, c, d, a, words[k + 8], 20, 1163531501);
    a = gg(a, b, c, d, words[k + 13], 5, -1444681467);
    d = gg(d, a, b, c, words[k + 2], 9, -51403784);
    c = gg(c, d, a, b, words[k + 7], 14, 1735328473);
    b = gg(b, c, d, a, words[k + 12], 20, -1926607734);
    a = hh(a, b, c, d, words[k + 5], 4, -378558);
    d = hh(d, a, b, c, words[k + 8], 11, -2022574463);
    c = hh(c, d, a, b, words[k + 11], 16, 1839030562);
    b = hh(b, c, d, a, words[k + 14], 23, -35309556);
    a = hh(a, b, c, d, words[k + 1], 4, -1530992060);
    d = hh(d, a, b, c, words[k + 4], 11, 1272893353);
    c = hh(c, d, a, b, words[k + 7], 16, -155497632);
    b = hh(b, c, d, a, words[k + 10], 23, -1094730640);
    a = hh(a, b, c, d, words[k + 13], 4, 681279174);
    d = hh(d, a, b, c, words[k + 0], 11, -358537222);
    c = hh(c, d, a, b, words[k + 3], 16, -722521979);
    b = hh(b, c, d, a, words[k + 6], 23, 76029189);
    a = hh(a, b, c, d, words[k + 9], 4, -640364487);
    d = hh(d, a, b, c, words[k + 12], 11, -421815835);
    c = hh(c, d, a, b, words[k + 15], 16, 530742520);
    b = hh(b, c, d, a, words[k + 2], 23, -995338651);
    a = ii(a, b, c, d, words[k + 0], 6, -198630844);
    d = ii(d, a, b, c, words[k + 7], 10, 1126891415);
    c = ii(c, d, a, b, words[k + 14], 15, -1416354905);
    b = ii(b, c, d, a, words[k + 5], 21, -57434055);
    a = ii(a, b, c, d, words[k + 12], 6, 1700485571);
    d = ii(d, a, b, c, words[k + 3], 10, -1894986606);
    c = ii(c, d, a, b, words[k + 10], 15, -1051523);
    b = ii(b, c, d, a, words[k + 1], 21, -2054922799);
    a = ii(a, b, c, d, words[k + 8], 6, 1873313359);
    d = ii(d, a, b, c, words[k + 15], 10, -30611744);
    c = ii(c, d, a, b, words[k + 6], 15, -1560198380);
    b = ii(b, c, d, a, words[k + 13], 21, 1309151649);
    a = ii(a, b, c, d, words[k + 4], 6, -145523070);
    d = ii(d, a, b, c, words[k + 11], 10, -1120210379);
    c = ii(c, d, a, b, words[k + 2], 15, 718787259);
    b = ii(b, c, d, a, words[k + 9], 21, -343485551);
    a = add(a, oa);
    b = add(b, ob);
    c = add(c, oc);
    d = add(d, od);
  }
  var hex = "";
  var arr = [a, b, c, d];
  for (var j = 0; j < 4; j++) {
    for (var m = 0; m < 4; m++) {
      var byte = (arr[j] >>> (m * 8)) & 0xff;
      hex += (byte < 16 ? "0" : "") + byte.toString(16);
    }
  }
  return hex;
}

function m123ClientToken() {
  var ts = Math.floor(Date.now() / 1000);
  var rev = String(ts).split("").reverse().join("");
  return ts + "," + m123Md5(rev);
}

function m123BaseHeaders(extra) {
  return Object.assign(
    {
      "User-Agent": NAMA_UA,
      Accept: "application/json",
      "Content-Type": "application/json",
      "Accept-Language": "en-US,en;q=0.9",
      "X-Request-Lang": "en",
      "X-Client-Info": JSON.stringify({ timezone: "Asia/Kolkata" }),
      Cookie: "123Movies_i18n_lang=en",
      Referer: SITE.base,
      Origin: M123_ORIGIN,
    },
    extra || {}
  );
}

function m123EnsureToken() {
  if (m123TokenCache.token && Date.now() < m123TokenCache.expiresAt) {
    return Promise.resolve(m123TokenCache.token);
  }
  return fetch(M123_ORIGIN + "/wefeed-h5api-bff/home", {
    headers: m123BaseHeaders({ "X-Client-Token": m123ClientToken() }),
  }).then(function (res) {
    if (!res.ok) throw new Error("123MoviesFree auth HTTP " + res.status);
    var xu = res.headers && res.headers.get ? res.headers.get("x-user") : "";
    if (!xu) throw new Error("123MoviesFree missing x-user header");
    var parsed = JSON.parse(xu);
    if (!parsed || !parsed.token) throw new Error("123MoviesFree missing token");
    m123TokenCache.token = parsed.token;
    m123TokenCache.expiresAt = Date.now() + M123_TOKEN_TTL_MS;
    return parsed.token;
  });
}

function m123ApiJson(url, token, opts) {
  opts = opts || {};
  var headers = m123BaseHeaders(
    Object.assign({ Authorization: "Bearer " + token }, opts.headers || {})
  );
  return namaFetchJson(url, {
    method: opts.method || "GET",
    headers: headers,
    body: opts.body,
  });
}

function m123Norm(s) {
  return String(s || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\bS\d+\s*-\s*S\d+\b/gi, " ")
    .replace(/\bSeason\s*\d+\b/gi, " ")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function m123ScoreItem(item, meta) {
  var itemNorm = m123Norm(item.title);
  var queries = [meta.title].concat(meta.altTitles || []);
  var bestTitle = 0;
  for (var i = 0; i < queries.length; i++) {
    var q = m123Norm(queries[i]);
    if (!q) continue;
    if (itemNorm === q) {
      bestTitle = Math.max(bestTitle, 100);
    } else if (itemNorm.indexOf(q) === 0 || q.indexOf(itemNorm) === 0) {
      bestTitle = Math.max(bestTitle, 70);
    } else {
      var qw = q.split(" ");
      var iw = itemNorm.split(" ");
      var hits = 0;
      for (var j = 0; j < qw.length; j++) {
        if (iw.indexOf(qw[j]) >= 0) hits++;
      }
      var ratio = qw.length ? hits / qw.length : 0;
      if (ratio >= 0.6) bestTitle = Math.max(bestTitle, Math.round(ratio * 55));
    }
  }
  if (!bestTitle) return 0;
  var score = bestTitle;
  var wantType = meta.type === "movie" ? 1 : 2;
  if (item.subjectType === wantType) score += 20;
  var itemYear = String(item.releaseDate || "").slice(0, 4);
  if (meta.year && itemYear) {
    if (itemYear === meta.year) score += 25;
    else if (Math.abs(+itemYear - +meta.year) <= 1) score += 10;
  }
  if (/\[hindi\]/i.test(item.title || "")) score += 5;
  return score;
}

function m123Search(meta, token) {
  var queries = [meta.title];
  if (meta.original && /^[\x20-\x7e]+$/.test(meta.original) && queries.indexOf(meta.original) < 0) {
    queries.push(meta.original);
  }
  (meta.altTitles || []).slice(0, 2).forEach(function (t) {
    if (queries.indexOf(t) < 0) queries.push(t);
  });

  function tryIdx(idx) {
    if (idx >= queries.length) return Promise.resolve(null);
    return m123ApiJson(M123_ORIGIN + "/wefeed-h5api-bff/subject/search", token, {
      method: "POST",
      body: JSON.stringify({ keyword: queries[idx], page: 1, perPage: 20, subjectType: 0 }),
    }).then(function (res) {
      var items = (res && res.data && res.data.items) || [];
      var best = null;
      var bestScore = 0;
      for (var i = 0; i < items.length; i++) {
        var sc = m123ScoreItem(items[i], meta);
        if (sc > bestScore) {
          bestScore = sc;
          best = items[i];
        }
      }
      if (best && bestScore >= 60) return best;
      return tryIdx(idx + 1).then(function (nextBest) {
        return nextBest || best;
      });
    });
  }
  return tryIdx(0);
}

function m123TitleLang(title) {
  var m;
  var re = /[\[\(]([^\]\)]+)[\]\)]/g;
  while ((m = re.exec(String(title || "")))) {
    var words = m[1].toLowerCase().split(/[^a-z]+/);
    for (var i = 0; i < words.length; i++) {
      if (words[i] && NAMA_LANGS[words[i]]) return NAMA_LANGS[words[i]];
    }
  }
  return "";
}

function m123NormLang(dub) {
  var code = String(dub.lanCode || "").toLowerCase().trim();
  if (code === "ptbr") code = "pt";
  var name = String(dub.lanName || "")
    .replace(/\b(dub|sub|original audio)\b/gi, "")
    .trim();
  if (!code && !name) return "";
  return namaLangCode({ lang: code, name: name });
}

function m123LangRank(iso) {
  var idx = NAMA_LANG_ORDER.indexOf(iso);
  return idx < 0 ? 99 : idx;
}

function m123PickDubs(detail, fallbackItem) {
  var subject = (detail && detail.data && detail.data.subject) || fallbackItem;
  var raw = (subject.dubs || []).filter(function (d) {
    return d.type === 0 && d.subjectId && d.detailPath;
  });
  if (!raw.length) {
    raw = [
      {
        subjectId: subject.subjectId,
        detailPath: subject.detailPath,
        lanCode: m123TitleLang(subject.title) || namaCountryLang(subject.countryIso),
        lanName: "",
      },
    ];
  }
  var seen = {};
  var list = [];
  for (var i = 0; i < raw.length; i++) {
    var d = raw[i];
    if (seen[d.subjectId]) continue;
    seen[d.subjectId] = true;
    var iso = m123NormLang(d);
    list.push({
      subjectId: d.subjectId,
      detailPath: d.detailPath,
      iso: iso,
      lanName: d.lanName || "",
    });
  }
  list.sort(function (a, b) {
    return m123LangRank(a.iso) - m123LangRank(b.iso);
  });
  return list.slice(0, 6);
}

function m123FetchDubStreams(dub, meta, token) {
  var se = meta.type === "tv" ? meta.season || 1 : 0;
  var ep = meta.type === "tv" ? meta.episode || 1 : 0;
  var qs =
    "?subjectId=" +
    encodeURIComponent(dub.subjectId) +
    "&se=" +
    se +
    "&ep=" +
    ep +
    "&detailPath=" +
    encodeURIComponent(dub.detailPath);
  var reqOpts = {
    headers: {
      Referer: SITE.base + "/movies/" + dub.detailPath,
      "x-fetc-url": "h5sec\u00a0",
      "x-fetch-thief": "everyday\u00a0",
      "X-Source": "",
    },
  };
  return m123ApiJson(M123_ORIGIN + "/wefeed-h5api-bff/subject/play" + qs, token, reqOpts)
    .catch(function () {
      return null;
    })
    .then(function (res) {
      var streams = ((res && res.data && res.data.streams) || []).filter(function (s) {
        return s && s.url && !s.vipLocked && parseInt(s.resolutions, 10) > 0;
      });
      if (streams.length) return streams;
      return m123ApiJson(M123_API + "/wefeed-h5api-bff/subject/download" + qs, token, reqOpts).then(function (dl) {
        return ((dl && dl.data && dl.data.downloads) || [])
          .filter(function (s) {
            return s && s.url && !s.vipLocked;
          })
          .map(function (s) {
            return Object.assign({}, s, { resolutions: String(s.resolution || s.resolutions || "") });
          });
      });
    })
    .then(function (streams) {
      if (!streams.length) return [];
      var hd = streams.filter(function (s) {
        var h = parseInt(s.resolutions, 10) || 0;
        return h === 1080 || h === 720;
      });
      var chosen = hd.length
        ? hd
        : streams.sort(function (a, b) {
            return (parseInt(b.resolutions, 10) || 0) - (parseInt(a.resolutions, 10) || 0);
          }).slice(0, 2);
      var audios = dub.iso ? [{ lang: dub.iso, name: namaLangFull(dub.iso) }] : [];
      var streamHeaders = {
        "User-Agent": NAMA_UA,
        Referer: M123_ORIGIN + "/",
      };
      return chosen.map(function (s) {
        var h = parseInt(s.resolutions, 10) || 0;
        var ctx = {
          site: SITE,
          meta: meta,
          audios: audios,
          format: "MP4",
          server: namaHost(s.url),
          host: namaHost(s.url),
          headers: streamHeaders,
        };
        return namaFormatStream(ctx, s.url, [h]);
      });
    })
    .catch(function () {
      return [];
    });
}

function getStreams(tmdbId, mediaType, season, episode) {
  return tmdbMeta(tmdbId, mediaType, season, episode)
    .then(function (meta) {
      return m123EnsureToken().then(function (token) {
        return m123Search(meta, token).then(function (item) {
          if (!item) return [];
          var detailUrl =
            M123_ORIGIN +
            "/wefeed-h5api-bff/detail?detailPath=" +
            encodeURIComponent(item.detailPath);
          return m123ApiJson(detailUrl, token).then(function (detail) {
            var dubs = m123PickDubs(detail, item);
            return Promise.all(
              dubs.map(function (d) {
                return m123FetchDubStreams(d, meta, token);
              })
            ).then(function (groups) {
              var all = [];
              groups.forEach(function (g) {
                all = all.concat(g);
              });
              return namaSortStreams(all);
            });
          });
        });
      });
    })
    .catch(function () {
      return [];
    });
}
