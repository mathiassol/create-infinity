<img src="icon.png" width="96" align="right" alt="">

# Create Infinity

Our friend group's Minecraft modpack — **Minecraft 1.21.1 · NeoForge**.
Full list of mods: **[MODS.md](MODS.md)**

---

## Install (first time)

You need the **[Modrinth app](https://modrinth.com/app)**. You do **not** need git or anything else.

1. Download **[Create-Infinity.mrpack](https://github.com/mathiassol/create-infinity/releases/latest/download/Create-Infinity.mrpack)**
2. In the Modrinth app click **+** (Create instance) → **Import** → pick the file you downloaded
3. Hit **Play**

## Update to the newest version

**You don't have to do anything.** Every time you press **Play**, a small window checks for updates,
installs them and closes by itself, then the game starts. If you're offline it just lets you play.

You can also update without starting the game: double-click **Update Create Infinity** on your desktop.

> **First time only:** in the Modrinth app right-click the instance → **Open folder** → double-click
> **`pull.bat`** once. That turns on the automatic updates and adds the desktop shortcut.

Your worlds, screenshots, keybinds, video settings and shaders are never touched.
New shared texture packs show up in Options → Resource Packs; your own texture packs stay yours.

## Something broke?

| Problem | Fix |
|---|---|
| Game crashes / mods missing after an update | Close Minecraft, double-click **Update Create Infinity** again |
| The update window says it couldn't update | Click **Copy details** and paste it in the group chat |
| You messed up a config and want the defaults back | Close Minecraft and delete that file from `config/` - the mod recreates it on the next launch |
| Update says "the pack now uses a different Minecraft / loader version" | Instance → Settings → Installation → set the version it tells you |
| You added your own mod and the game crashes with "duplicate mod" | Delete that jar from the `mods` folder |
| Nothing works | Delete the instance and install again from the `.mrpack` (back up `saves` first!) |

Still stuck? [Open an issue](https://github.com/mathiassol/create-infinity/issues) or ask in the group chat.

**Your own extra mods/resourcepacks are fine** — the updater only manages files that belong to the pack. Mods you **disable** in the Modrinth app stay disabled.

---

## For maintainers

See **[MAINTAINING.md](MAINTAINING.md)**. Short version: change mods in the Modrinth app → double-click `push.bat`.
