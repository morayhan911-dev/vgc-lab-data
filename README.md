# vgc-lab-data

The data pipeline for **VGC Lab**, a personal Pokémon Champions VGC companion app.
It turns three public sources into small, versioned JSON files on GitHub Pages:

- **Pokémon Showdown** (`smogon/pokemon-showdown`, built from a pinned master commit): every species incl. Megas, moves, abilities, items, natures, type chart, learnsets and legality, plus a browser build of the battle simulator.
- **Smogon usage stats** (monthly "chaos" files): usage, items, abilities, moves, SP spreads, teammates, checks and counters.
- **Limitless VGC** (public API): recent and ongoing tournaments, standings, open teamlists, match results.

Data: https://morayhan911-dev.github.io/vgc-lab-data/manifest.json

This repo is public because GitHub gives public repos free Pages and unlimited Actions minutes. It holds **no secrets and no personal data**, only the pipeline code and public game data.

Tournament data comes from [Limitless](https://play.limitlesstcg.com) and usage stats from [Smogon](https://www.smogon.com/stats/). Pokémon and all related names are © Nintendo / Game Freak / The Pokémon Company. Not affiliated with any of them.

## How it works, in one picture

```
            every 15 min                        every 30 min
          ┌─────────────┐                    ┌──────────────┐
          │ detect.yml  │  Showdown changed? │ refresh.yml  │
          │ (~15 s)     │──── or reg due? ──▶│              │
          └─────────────┘         yes        └──────┬───────┘
                                    │               │
                                    ▼               ▼
                              ┌──────────────────────────┐
                              │ build.yml                │
                              │  1. clone gh-pages→site/ │  caches + last good data
                              │  2. pipeline/src/main.ts │
                              │  3. validate (schema,    │
                              │     shrink, legality)    │
                              │  4. force-push gh-pages  │  one orphan commit
                              └────────────┬─────────────┘
                                           ▼
                             GitHub Pages: manifest.json + hashed files
                                           ▼
                             VGC Lab app (fetches, caches in IndexedDB)
```

## The files it publishes

```
manifest.json                                  small, always re-fetched (app adds ?t=<now>)
reg/<REG>/<hash>/dex.json                      species, moves, abilities, items, natures, types, legal flags
reg/<REG>/<hash>/learnsets.json                legal moves per legal species
reg/<REG>/<hash>/usage.json                    Smogon chaos, slimmed, all 4 rating cutoffs
reg/<REG>/<hash>/metasets.json                 most common set of the top 60 species
reg/<REG>/<hash>/tournaments.json              event index with top 8 teams
reg/<REG>/events/<id>/<hash>/event.json        one event: standings + open teamlists
reg/<REG>/<hash>/winrates.json                 species win % and species-vs-species, with sample sizes
reg/<REG>/<hash>/tournament-builds.json        what players run, per species, last 7 / 30 days / whole regulation
sim/<showdown commit>/showdown.js              Showdown sim + validator + Champions data, one ESM file for a Web Worker
schema/v1.json                                 JSON Schema for all of the above
```

Every path except `manifest.json` contains a hash of its content. A file at a given path never changes, so the app (and the browser) can cache it forever. The app reads `manifest.json`, sees which paths changed, and downloads only those.

The manifest is written **last**. If anything fails before that, nothing is published and the app keeps the last good data.

## Regulations and the day-one switch

`regulations.json` is the one hand-edited file. It names each regulation and can schedule a start:

```json
{ "id": "M-D", "name": "Regulation Set M-D", "startsAt": "2026-12-02T00:00:00Z" }
```

`pipeline/src/regulations/resolve.ts` decides the status of each regulation:

- **current**: the newest regulation that Showdown has *and* whose `startsAt` (if any) has passed.
- **scheduled**: newer than current. The app flips to it on its own at `startsAt`, even offline.
- **past**: older ones. They stay selectable in the app.
- **pending**: announced in `regulations.json` but Showdown has no format for it yet. No files until Showdown merges it.

Showdown's own pattern makes detection automatic: the current regulation is `[Gen 9 Champions] VGC <year> Reg <X>` on `mod: 'champions'`; when a new one arrives, the old one moves to `mod: 'championsreg<x>'` with `searchShow: false`. The pipeline lists every such format, so a new regulation needs **no code change**.

On the day M-D lands on Showdown master, `detect.yml` sees the commit within 15 minutes, rebuilds, exports M-D's legality and item pool, ships the matching sim bundle and (once `startsAt` passes) flips `current` and adds a "Reg M-D is live" notice. "Run workflow" on `detect.yml` or `build.yml` (also from the GitHub mobile app) forces it at once.

**Day-one meta gap.** Smogon publishes a month's stats after the month ends. Until a new regulation has its own file, its `usage.json` is the previous regulation's latest stats, filtered to species still legal, with provenance `source: "carryover"`. Limitless teamlists for the new format count from the first event.

Every stat block carries **provenance**: regulation, source, a human label (`"chaos 2026-10, cutoff 1630, 1,649,648 battles"`), sample size and time.

## The code

```
pipeline/src/
  main.ts                 entry point: runs every step below, writes site/
  detect.ts               the cheap 15-minute check
  util.ts                 fetch with retries, content-hashed writes, small helpers
  showdown/build.ts       git fetch one exact commit, npm install --ignore-scripts, Showdown's own build
  showdown/export.ts      dex + learnsets + legality via Showdown's Dex and TeamValidator
  showdown/bundle.ts      esbuild: the sim as one browser file (see below)
  smogon/chaos.ts         chaos fetch, slim, trend, carry-over, metasets
  limitless/limitless.ts  events, standings, pairings; win rates; tournament builds
  regulations/resolve.ts  current / scheduled / past; notices
  schema/                 types + JSON Schema, copied from vgc-lab packages/core/src/schema
  validate.ts             the publish gate
pipeline/test/            node --test
```

### Why Showdown is built from git

The npm package `pokemon-showdown` lags months behind master and has no Champions mod. So the pipeline fetches master at one commit (`git fetch --depth 1 <sha>`), builds it, and records that commit in the manifest. Legality always comes from the format's own mod and validator: Champions has its own item pool (no Choice Specs, Assault Vest, Safety Goggles) and Stat Points (0–32 per stat, 66 total) instead of EVs.

### How the sim runs in a browser

Showdown loads its data with `require(<computed path>)`, which a browser does not have. `showdown/bundle.ts`:

1. lists every data module the Champions formats need (base data, text, `data/mods/champions*`, `config/formats`),
2. puts them in a static table and rewrites each computed `require(...)` into a lookup in that table,
3. shims the few Node built-ins the sim touches (`fs.readdirSync`, `path`, `util.isDeepStrictEqual`, `crypto`),
4. replaces Showdown's `lib/index` (which pulls in networking and databases) with just `Streams` and `Utils`,
5. keeps only the formats that run on the bundled mods.

The result is one ESM file (~8 MB, ~1.3 MB gzipped) exporting `Dex`, `TeamValidator`, `Teams`, `BattleStream`, `getPlayerStreams`, `PRNG`. Tested in a Chromium module Web Worker: 50 Reg M-C games at ~25 ms each. The manifest carries its `sha256`; the app checks it before running it.

### Being polite to the sources

- **Limitless** allows 50 requests per 5 minutes. One run spends at most 45 and stops on HTTP 429. Finished events (older than 48 h) are cached in `site/cache/limitless/` and never fetched again; events of the last 48 h are re-fetched at most every 25 minutes. A fresh repo backfills older events over a few runs.
- **Smogon** files for a finished month never change. Each month is fetched once, slimmed, and cached in `site/cache/smogon/`.
- **Showdown**: one `git ls-remote` per 15 minutes; a full fetch only when master touches `config/formats.ts`, `sim/` or `data/` (outside random battles and non-Champions mods).

### The publish gate (`validate.ts`)

The run fails, and publishes nothing, if:

- any file fails the JSON Schema (`schema/v1.json`),
- a dex has no legal species, items or moves, or the learnsets are empty,
- a file shrank by more than 50 % compared to the previous version (`allow_shrink` on a manual `build.yml` run overrides this one check),
- a non-pending regulation has no dex, or the sim bundle is missing.

If Smogon or Limitless fail mid-run, the previous files for that source are kept and `manifest.sources[].ok` is `false`, so the app can say "data source X is N hours old".

## Run it locally

Needs Node 24+ (runs TypeScript directly) and git.

```sh
npm ci --ignore-scripts
npm test
node pipeline/src/main.ts --site site --work .work   # first run ~10 min (Smogon downloads), then ~1 min
node pipeline/src/detect.ts                          # prints build=true|false
```

## Cost

$0. Public repo: free Actions minutes and free Pages. No secrets, no paid services. The only token used is the workflow's own `GITHUB_TOKEN` (push to `gh-pages`, GitHub API for the Showdown compare).
