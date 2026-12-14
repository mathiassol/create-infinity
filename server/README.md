# Create Infinity survival server

A dedicated server for the pack, plus a small web panel that runs and updates it.

| | |
|---|---|
| Join | `mc.mathiassol.dev` |
| Panel | https://mc-panel.mathiassol.dev (password in the cloudify secret `PANEL_PASSWORD`) |
| Voice chat | `voice-mc.mathiassol.dev` UDP 24454 |
| Runs on | cloudify pod `mc` (Netcup#1, 24 GB, 8 cores), all data in volume `mc-data` at `/data` |

## How it works

The pod runs `panel/boot.sh`, which keeps the Node panel (`panel/src`) running. The panel starts Minecraft
itself (NeoForge, Java 21) as a detached process, so restarting or redeploying the panel never restarts the game.

What the server gets from the pack (nothing else):

- **mods**: every mod in `pack/manifest.json` except client-only ones (Modrinth marks them `server: unsupported`),
  plus the server-only extras in `server.json` → `extraMods` (Chunky, Neruina + Configurable).
- **KubeJS**: the folders listed in `server.json` → `kubejs` (`server_scripts`, `startup_scripts`, `data`).
- **pack content**: the paths in `server.json` → `include`: `config/tectonic.json` (the world shape) and
  `config/ftbquests/quests` (the quest book). **No other configs are copied**; the server generates its own.

## Updating (the Update button)

1. Downloads the newest pack commit from GitHub and keeps only server mods (hash-checked, cached).
2. Scans every jar: mod ids, required dependencies and versions, duplicates, jar-in-jar, client-only hints,
   and everything that touches **world generation**: worldgen data (biomes, features, structures, noise,
   dimensions, biome modifiers, worldgen tags, structure templates, vanilla overrides) and mixins whose
   targets are world-gen classes (read from the real `@Mixin` annotations).
3. Diffs against what is installed: added/removed/updated mods, changed worldgen files per mod, KubeJS
   scripts that touch worldgen, changes to `tectonic.json`, removed mods whose blocks would vanish.
4. Boots the new mod set on a throwaway world next to the live server and checks it reaches "Done".
5. Shows a report: **SAFE**, **REVIEW** (boots fine, but changes world gen or removes content) or
   **BLOCKED** (does not boot / hard incompatibility). You approve or cancel.
6. On approve: world backup → stop → swap mods/scripts (old set kept for **Roll back**) → start.

## Changing the server

| You want to… | Do this |
|---|---|
| Keep a mod off the server | Add `{"slug": "...", "reason": "..."}` to `exclude` in `server.json`, push, run Update. (Or "Exclude" in the report.) |
| Add a server-only mod | Add it to `extraMods` in `server.json` (Modrinth url + sha1), push, run Update |
| Change difficulty, view distance… | Defaults for a new world are in `server.json` → `properties`. For the existing world edit `/data/server/server.properties` (`cloudify files`) and restart |
| Change memory | Panel → Overview → Settings |
| Update the panel itself | `powershell -File server\deploy.ps1` (Minecraft keeps running) |
| Panel CLI inside the pod | `cloudify exec mc -- /data/runtime/node-v22.12.0-linux-x64/bin/node /data/panel/src/ctl.js GET /api/status` |

## Layout of `/data`

```
server/      the live server (mods, kubejs, config, world, logs)   libraries -> neoforge/<ver>/libraries
neoforge/    installed NeoForge versions
backups/     world backups (.tar.gz): daily 05:00 (keep 7), pre-update (5), manual (10)
releases/    previous mod sets for rollback (keep 3)
staging/     update being checked
cache/       jars by sha1 + scan results
state/       panel state (current.json = installed version, settings, history, reports)
panel/       this panel's code
```
