// Play4u (play4u.org): IMDb-keyed movies & series with sealed HLS master playlists.
var SITE = { name: "Play4u", base: "https://play4u.org" };
var PA_ORIGIN = "https://play4u.org";
var PA_SEAL_SECRET = "f7329be5140bfa12d1865b74cb5b39a310bf83344e86a977dce89065d549f926";
var PA_B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function paUtf8Bytes(str) {
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) {
      bytes.push(c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      var c2 = str.charCodeAt(++i);
      var cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return bytes;
}

function paBytesToUtf8(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; ) {
    var b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    } else {
      var cp = ((b0 & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function paB64Decode(b64) {
  var s = String(b64 || "").replace(/[^A-Za-z0-9+/]/g, "");
  var out = [];
  for (var i = 0; i < s.length; i += 4) {
    var n =
      (PA_B64.indexOf(s.charAt(i)) << 18) |
      (PA_B64.indexOf(s.charAt(i + 1)) << 12) |
      ((i + 2 < s.length ? PA_B64.indexOf(s.charAt(i + 2)) : 0) << 6) |
      (i + 3 < s.length ? PA_B64.indexOf(s.charAt(i + 3)) : 0);
    out.push((n >> 16) & 255);
    if (i + 2 < s.length) out.push((n >> 8) & 255);
    if (i + 3 < s.length) out.push(n & 255);
  }
  return out;
}

var PA_SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function paSha256Bytes(bytes) {
  var len = bytes.length;
  var msg = bytes.slice();
  msg.push(0x80);
  while ((msg.length + 8) % 64 !== 0) msg.push(0);
  var bitLen = len * 8;
  var hi = Math.floor(bitLen / 0x100000000);
  var lo = bitLen >>> 0;
  msg.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
  msg.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);

  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var W = new Array(64);
  for (var off = 0; off < msg.length; off += 64) {
    for (var i = 0; i < 16; i++) {
      var j = off + i * 4;
      W[i] = ((msg[j] << 24) | (msg[j + 1] << 16) | (msg[j + 2] << 8) | msg[j + 3]) >>> 0;
    }
    for (i = 16; i < 64; i++) {
      var x = W[i - 15];
      var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      var y = W[i - 2];
      var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (i = 0; i < 64; i++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ (~e & g);
      var t1 = (h + S1 + ch + PA_SHA_K[i] + W[i]) >>> 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  var out = [];
  for (i = 0; i < 8; i++) {
    out.push((H[i] >>> 24) & 255, (H[i] >>> 16) & 255, (H[i] >>> 8) & 255, H[i] & 255);
  }
  return out;
}

function paSha256Hex(bytes) {
  var b = paSha256Bytes(bytes);
  var hex = "";
  for (var i = 0; i < b.length; i++) {
    hex += (b[i] < 16 ? "0" : "") + b[i].toString(16);
  }
  return hex;
}

function paUnseal(k) {
  var max = k.m || 150000;
  var nonce = -1;
  for (var i = 0; i <= max; i++) {
    if (paSha256Hex(paUtf8Bytes(k.s + i)) === k.c) {
      nonce = i;
      break;
    }
  }
  if (nonce < 0) throw new Error("Play4u: seal nonce not found");
  var key = paSha256Bytes(paUtf8Bytes(k.s + ":" + nonce + ":" + PA_SEAL_SECRET));
  var cipher = paB64Decode(k.b);
  var out = new Array(cipher.length);
  for (var off = 0, ctr = 0; off < cipher.length; off += 32, ctr++) {
    var block = paSha256Bytes(
      key.concat([(ctr >>> 24) & 255, (ctr >>> 16) & 255, (ctr >>> 8) & 255, ctr & 255])
    );
    for (var j = 0; j < 32 && off + j < cipher.length; j++) {
      out[off + j] = cipher[off + j] ^ block[j];
    }
  }
  return JSON.parse(paBytesToUtf8(out));
}

function paApplyPatch(play, patches) {
  for (var i = 0; i < patches.length; i++) {
    var path = patches[i][0];
    var val = patches[i][1];
    if (!Array.isArray(path) || path[0] !== "p") continue;
    var cur = play;
    for (var j = 1; j < path.length - 1; j++) {
      if (!cur || typeof cur !== "object") break;
      cur = cur[path[j]];
    }
    if (cur && typeof cur === "object") cur[path[path.length - 1]] = val;
  }
}

function paExtractPlay(html) {
  var m = /window\.__PA_PLAY__\s*=\s*(\{[\s\S]*?\});/.exec(html);
  if (!m) return null;
  var play = JSON.parse(m[1]);
  if (play && play.k && play.k.b) {
    paApplyPatch(play, paUnseal(play.k));
  }
  return play;
}

function paFetchHtml(url) {
  return fetch(url, {
    headers: { "User-Agent": NAMA_UA, Referer: PA_ORIGIN + "/" },
  }).then(function (r) {
    if (!r.ok) throw new Error("Play4u HTTP " + r.status + " for " + url);
    return r.text();
  });
}

function paPad2(n) {
  var s = String(n || 1);
  return s.length < 2 ? "0" + s : s;
}

function paFindImdbId(meta) {
  return tmdbGet("/" + (meta.type === "movie" ? "movie" : "tv") + "/" + meta.tmdbId + "/external_ids")
    .then(function (r) {
      return (r && r.imdb_id) || "";
    })
    .catch(function () {
      return "";
    })
    .then(function (imdb) {
      if (imdb) return imdb;
      return paFetchHtml(PA_ORIGIN + "/?q=" + encodeURIComponent(meta.title))
        .then(function (html) {
          var re = meta.type === "movie" ? /href="\/watch\/(tt\d+)"/i : /href="\/series\/(tt\d+)"/i;
          var m = re.exec(html);
          return m ? m[1] : "";
        })
        .catch(function () {
          return "";
        });
    });
}

function paDedupAudios(media) {
  var seen = {};
  var out = [];
  media.forEach(function (m) {
    if (m.type !== "AUDIO") return;
    var key = (m.lang || m.name || "").toLowerCase();
    if (key && seen[key]) return;
    if (key) seen[key] = true;
    out.push(m);
  });
  return out;
}

function paBuildStreamsFromMaster(masterUrl, meta) {
  var headers = { "User-Agent": NAMA_UA, Referer: PA_ORIGIN + "/" };
  return namaFetchText(masterUrl, { headers: headers }).then(function (text) {
    var parsed = fpParseMaster(text, masterUrl);
    if (!parsed.variants.length) return [];
    var audios = paDedupAudios(parsed.media);
    var subs = parsed.media.filter(function (m) {
      return m.type === "SUBTITLES";
    });
    // Replace parsed.media with deduplicated audios + subtitles so fpBuildPlaylist stays clean.
    var cleanParsed = { media: audios.concat(subs), variants: parsed.variants };
    var base = {
      site: SITE,
      meta: meta,
      host: namaHost(masterUrl),
      audios: audios,
      headers: headers,
    };
    var heights = WANTED_HEIGHTS.filter(function (h) {
      return cleanParsed.variants.some(function (v) {
        return v.height === h;
      });
    });
    if (!heights.length) {
      heights = [
        Math.max.apply(
          null,
          cleanParsed.variants.map(function (v) {
            return v.height;
          })
        ),
      ];
    }
    if (PER_RES_MODE === "master") {
      var best = cleanParsed.variants.filter(function (x) {
        return x.height === heights[0];
      })[0] || cleanParsed.variants[0];
      return [namaFormatStream(base, masterUrl, heights, best && best.inf)];
    }
    var streams = [];
    heights.forEach(function (h) {
      var v = cleanParsed.variants.filter(function (x) {
        return x.height === h;
      })[0];
      if (!v) return;
      var url = "data:application/vnd.apple.mpegurl;base64," + namaBase64(fpBuildPlaylist(cleanParsed, v));
      streams.push(namaFormatStream(base, url, [h], v.inf));
    });
    return streams;
  });
}

function paResolvePage(pageUrl, meta) {
  return paFetchHtml(pageUrl).then(function (html) {
    var play = paExtractPlay(html);
    if (!play) return [];
    var urls = [];
    (play.streams || []).forEach(function (s) {
      if (s && s.m3u8_url && urls.indexOf(s.m3u8_url) < 0) urls.push(s.m3u8_url);
    });
    if (!urls.length && play.item && play.item.video_url) urls.push(play.item.video_url);
    if (!urls.length) return [];
    return Promise.all(
      urls.map(function (u) {
        return paBuildStreamsFromMaster(u, meta).catch(function () {
          return [];
        });
      })
    ).then(function (groups) {
      var all = [];
      groups.forEach(function (g) {
        all = all.concat(g);
      });
      return namaSortStreams(all);
    });
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var directImdb = /^tt\d+$/i.test(String(tmdbId)) ? String(tmdbId) : "";
  return tmdbMeta(tmdbId, mediaType, season, episode)
    .then(function (meta) {
      var p = directImdb ? Promise.resolve(directImdb) : paFindImdbId(meta);
      return p.then(function (imdb) {
        if (!imdb) return [];
        var url =
          meta.type === "movie"
            ? PA_ORIGIN + "/watch/" + imdb
            : PA_ORIGIN + "/series/" + imdb + "/s-" + paPad2(meta.season || 1) + "/ep-" + paPad2(meta.episode || 1);
        return paResolvePage(url, meta);
      });
    })
    .catch(function () {
      return [];
    });
}
