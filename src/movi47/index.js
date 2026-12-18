// Movi47 (movi47.site): TMDB-keyed movies & series via WhyWorry/9ime HLS sessions.
var SITE = { name: "Movi47", base: "https://movi47.site" };
var M47_ORIGIN = "https://movi47.site";
var M47_PLAYER = "https://stream.9ime.live";

function m47SessionHeaders() {
  return {
    "Content-Type": "application/json",
    Origin: M47_PLAYER,
    Referer: M47_PLAYER + "/",
  };
}

function m47StreamHeaders() {
  return {
    Referer: M47_PLAYER + "/",
    Origin: M47_PLAYER,
    "User-Agent": NAMA_UA,
  };
}

function m47ServerName(label) {
  return String(label || "Movi47").split(" · ")[0].trim() || "Movi47";
}

function m47AudioFromLabel(label, meta) {
  var parts = String(label || "").split(" · ");
  for (var i = 1; i < parts.length; i++) {
    var p = parts[i].trim();
    if (!p || /^(\d+p|hd|4k|on demand)$/i.test(p)) continue;
    var low = p.toLowerCase();
    if (NAMA_LANGS[low]) return [{ lang: NAMA_LANGS[low].toLowerCase(), name: p }];
  }
  if (meta && meta.originalLanguage) {
    return [{ lang: meta.originalLanguage, name: meta.originalLanguage }];
  }
  return [];
}

function m47NormalizeAudios(audios, label, meta) {
  if (!audios || !audios.length) return m47AudioFromLabel(label, meta);
  return audios.map(function (a) {
    if ((!a.lang || /^und$/i.test(a.lang)) && /^original$/i.test(a.name || "") && meta && meta.originalLanguage) {
      return Object.assign({}, a, { lang: meta.originalLanguage });
    }
    return a;
  });
}

function m47GetTicket(meta) {
  var payload =
    meta.type === "movie"
      ? { type: "movie", tmdbId: Number(meta.tmdbId) }
      : {
          type: "tv",
          tmdbId: Number(meta.tmdbId),
          season: Number(meta.season || 1),
          episode: Number(meta.episode || 1),
        };
  return namaFetchJson(M47_ORIGIN + "/api/whyworry/ticket", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: M47_ORIGIN,
      Referer: M47_ORIGIN + "/",
    },
    body: JSON.stringify(payload),
  }).then(function (j) {
    if (!j || !j.ticket) throw new Error("Movi47: no ticket");
    return j.ticket;
  });
}

function m47CreateSession(ticket) {
  return namaFetchJson(M47_PLAYER + "/v1/sessions", {
    method: "POST",
    headers: m47SessionHeaders(),
    body: JSON.stringify({ ticket: ticket, embedOrigin: M47_ORIGIN }),
  });
}

function m47SwitchSource(sessionId, accessToken, sourceId) {
  return namaFetchJson(M47_PLAYER + "/v1/sessions/" + sessionId + "/source", {
    method: "POST",
    headers: m47SessionHeaders(),
    body: JSON.stringify({ sourceId: sourceId, accessToken: accessToken, manual: true }),
  });
}

function m47CollectSources(session) {
  var pb = session && session.playback;
  if (!pb || !pb.manifestUrl) return Promise.resolve([]);
  var out = [];
  var seenLabels = {};
  var sources = Array.isArray(pb.sources) ? pb.sources : [];
  var defSrc = sources.filter(function (s) {
    return s.sourceId === pb.sourceId;
  })[0];
  var defLabel = (defSrc && defSrc.label) || "Movi47";
  seenLabels[defLabel] = true;
  out.push({ label: defLabel, manifestUrl: pb.manifestUrl });

  var extras = [];
  sources.forEach(function (s) {
    if (!s || !s.sourceId || s.sourceId === pb.sourceId) return;
    var lbl = s.label || s.sourceId;
    if (seenLabels[lbl]) return;
    seenLabels[lbl] = true;
    extras.push(s);
  });

  if (!extras.length || !session.sessionId || !session.accessToken) return Promise.resolve(out);
  return Promise.all(
    extras.map(function (s) {
      return m47SwitchSource(session.sessionId, session.accessToken, s.sourceId)
        .then(function (res) {
          if (res && res.playback && res.playback.manifestUrl) {
            return { label: s.label || s.sourceId, manifestUrl: res.playback.manifestUrl };
          }
          return null;
        })
        .catch(function () {
          return null;
        });
    })
  ).then(function (extraRes) {
    extraRes.forEach(function (item) {
      if (item) out.push(item);
    });
    return out;
  });
}

function m47BuildStreamsFromManifest(manifestUrl, label, meta) {
  var fullUrl = namaResolveUrl(manifestUrl, M47_PLAYER + "/");
  var headers = m47StreamHeaders();
  var serverName = m47ServerName(label);
  return namaFetchText(fullUrl, { headers: headers }).then(function (text) {
    var parsed = fpParseMaster(text, fullUrl);
    if (!parsed.variants.length) {
      if (text.indexOf("#EXTINF:") < 0) return [];
      var hm = /(\d{3,4})p/i.exec(label || "");
      var h = hm ? +hm[1] : /\bHD\b/i.test(label || "") ? 1080 : 0;
      var audios0 = m47AudioFromLabel(label, meta);
      return [
        namaFormatStream(
          { site: SITE, meta: meta, host: namaHost(fullUrl), server: serverName, audios: audios0, headers: headers },
          fullUrl,
          [h],
          ""
        ),
      ];
    }
    var rawAudios = parsed.media.filter(function (m) {
      return m.type === "AUDIO";
    });
    var audios = m47NormalizeAudios(rawAudios, label, meta);
    var subs = parsed.media.filter(function (m) {
      return m.type === "SUBTITLES";
    });
    var cleanParsed = { media: rawAudios.concat(subs), variants: parsed.variants };
    var base = {
      site: SITE,
      meta: meta,
      host: namaHost(fullUrl),
      server: serverName,
      audios: audios,
      headers: headers,
    };
    var wantedList = [2160].concat(WANTED_HEIGHTS);
    var heights = wantedList.filter(function (h) {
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
      var best =
        cleanParsed.variants.filter(function (x) {
          return x.height === heights[0];
        })[0] || cleanParsed.variants[0];
      return [namaFormatStream(base, fullUrl, heights, best && best.inf)];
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

function m47ResolveMeta(meta) {
  return m47GetTicket(meta)
    .then(m47CreateSession)
    .then(m47CollectSources)
    .then(function (sources) {
      return Promise.all(
        sources.map(function (src) {
          return m47BuildStreamsFromManifest(src.manifestUrl, src.label, meta).catch(function () {
            return [];
          });
        })
      );
    })
    .then(function (groups) {
      var all = [];
      groups.forEach(function (g) {
        all = all.concat(g);
      });
      return namaSortStreams(all);
    });
}

function getStreams(tmdbId, mediaType, season, episode) {
  return tmdbMeta(tmdbId, mediaType, season, episode)
    .then(m47ResolveMeta)
    .catch(function () {
      return [];
    });
}
