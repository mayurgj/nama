# NAMA

Nuvio local-scraper providers and downloader for multi-audio Indian-dub anime, movies, and series (Hindi, Tamil, Telugu, Malayalam, Kannada, Bengali, Punjabi, English, Japanese) in 1080p and 720p.

## Install

In Nuvio, go to Settings → Plugins (Local Scrapers) → add repository:

```
https://raw.githubusercontent.com/mayurgj/nama/main/manifest.json
```

## Providers

| Provider | Site | Types | Audio |
|---|---|---|---|
| AnimeSalt | animesalt.cx | movie, tv | HI • TA • TE • EN • JA |
| WatchAnimeWorld | watchanimeworld.one | movie, tv | HI • TA • TE • ML • BN • EN • JA |
| MultiMovies | multimovies.wtf (rotating mirror) | movie, tv | HI • TA • TE • EN • JA |
| PRMovies | prmovies.institute | movie, tv | HI • TA • TE • ML • BN • PA • EN |
| DesiSerials | desi-serials.to | tv | HI |
| 123MoviesFree | 123moviesfree.club/en | movie, tv | HI • TA • TE • ML • BN • EN |
| M2Box | m2box.org | movie, tv | HI • TA • TE • ML • KN • BN • EN |
| Play4u | play4u.org | movie, tv | HI • TA • TE • KN • ML • EN |
| Movi47 | movi47.site | movie, tv | EN • HI • TA • TE • JA |

## Downloader

CLI and local web UI (Node 18+, `ffmpeg` optional for `.mkv` muxing):

```bash
node scripts/download.js <tmdb-id|provider-url> [options]
node scripts/server.js
```

Building, testing, sorting and how the providers work: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
