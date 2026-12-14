# December for CyTube

### Install or update on your CyTube channel

Make sure the ad images, companion models, dance file and `loader.html` are on the media server. Check that the paths and filenames in [config.js](config.js) match the server exactly, including capitalization.

1. Push the commit to GitHub and copy its full commit hash with `git rev-parse HEAD`.
2. Open your CyTube channel and go to **Channel Settings → Admin Settings**.
3. Set **External CSS** and **External Javascript** to the URLs below. Replace `OWNER` with the GitHub account that hosts December and `COMMIT` with the same hash in both URLs. If you already have these URLs, just replace the hash after `@`.

   | Field | URL |
   | :--- | :--- |
   | External CSS | `https://cdn.jsdelivr.net/gh/OWNER/December@COMMIT/december.css` |
   | External Javascript | `https://cdn.jsdelivr.net/gh/OWNER/December@COMMIT/december.js` |

4. Wait for the fields to save automatically, then reload the channel. To roll back, restore the previous hash in both fields and reload.

### Asset settings

Edit [config.js](config.js) in the root of the repo. December loads it from the same commit as the channel script. Publish the new commit and update the channel URLs after a config change.

* **Ads** — Check that `ads.folder` points to the server directory containing the files listed in `ads.images`. With the default settings, [AMD.png](https://balancer.toradora-xmas-stream.com/public_videos/Advertisements/AMD.png) should open directly.
* **Adding ads** — Upload the image and append its exact filename to `ads.images`. Keep the original 62 names first. The existing lottery script supplies the chat codes. When a filter returns an `img.advertisement`, December keeps the matching image where possible and shares the rotation with the added files. `ads.chancePercent` controls how often December sends a code. Set it to zero to disable sending.
* **Companions** — Check that `companionFolder` points to the server directory containing the models, the shared dance file and [loader.html](Media/dance/loader.html). Match the filenames in `companion.models`, `companion.motion` and `companion.replicaLoader` to those files. Each model key is a command name and a mod panel option. Set its height in pixels and choose the default with `companion.defaultModel`. Run the [companion test](tests/vrm-companion-test.html) to verify the loader works in a frame. Other model hosts need to allow cross-origin reads from CyTube.

### Chat commands

All commands are case-insensitive regarding the command name itself (e.g., `/snow` or `/SNOW`), but parameter sensitivity varies. Commands are generally restricted to Moderators/Admins based on the logic found in `formatChatMessage`.

### Mod Panel
Open **Mod panel** under chat to send effect commands. Under **Overlays**, use **Multistream Drifter** for picture in picture or **Loopy → Ego Death** for the tunnel. **Channel effects** at the bottom lets you enable or disable effects for everyone.

* Drag the title bar to move the panel. Click section headings to fold them away. The panel remembers its position and folded sections.
* **−** minimizes the panel to its title bar, keeping **Stop all** handy. Click **□** or **Mod panel** to restore your inputs and scroll position.
* **×** closes just the panel. Running effects continue. **Stop all** immediately stops effects for everyone.

Try the [local mod panel preview](tests/mod-panel-test.html) over HTTP to see the commands without posting to chat.

### Global Controls
These commands control the effects system globally or locally for the user.

| Command | Description |
| :--- | :--- |
| `/effects_enable` | Globally enables the effects system. |
| `/effects_disable` | Globally disables the effects system (preventing new ones from starting). |
| `/effects_stop` | Immediately stops all currently running effects. |
| **Button** | There is also a local "Effects ON/OFF" button in the chat wrap that toggles rendering locally. |

---

### Visual & Overlay Effects

#### `/pip` · Multistream Drifter (picture in picture)

Send `/pip https://example.com/Clip.mp4` with a direct HTTPS video link, or paste it into **Mod panel → Overlays → Multistream Drifter** and press **Play**. Use a file the browser can play, such as an MP4. The URL goes through channel chat, so only use links you can share with viewers.

* A small player opens in the bottom right for viewers with effects enabled. It starts with sound at 75% volume and leaves the main stream's volume alone. If your browser blocks autoplay, press **Play**. Use the controls to adjust volume, pause or seek locally.
* Drag the title bar to move it or the upper-left arrow to resize it. You can also focus either control and use the arrow keys. **×** closes it just for you.
* The player opens and closes like a CRT television. Sound stops immediately when you close it. The animations are skipped if you have reduced motion enabled.
* When the video ends, the player disappears. A new `/pip <URL>` replaces it. Send `/pip close` (or `/pip off`) to close it for everyone.

#### `/snow`
Enables a WebGL snow overlay on the screen.
* **Syntax:** `/snow [level]`
* **Stop:** `/snow off`
* Sending `/snow <level>` while it's already snowing changes the level in place.
* **Parameters (Level):**
    * `low`, `dust`, `light` (Light snow)
    * `medium`, `normal` (Default)
    * `high`, `blizzard` (Heavy snow)
    * `prime95`, `space_heater`, `whiteout` (Heavier snow)
    * `danger`, `bigdanger`, `canada`, `death` (Maximum particle count)

#### `/storm`
A heavier, more realistic snowstorm, separate from `/snow`. Wind pushes the snow around, gusts sweep across the screen, and snow piles up on chat messages, the userlist and the panel edges. All of it runs on the GPU, and higher intensities are meant to be heavy.
* **Syntax:** `/storm [words...]`. Each word changes one thing and leaves the rest alone, so you can build it up: `/storm 10`, then `/storm gusty left`.
* **Stop:** `/storm off` (the snow stops and the piles melt away)
* **Parameters:**
    * A number sets the intensity (default `4`). 1–5 is normal snow, 10 is a blizzard. Above 10 it adds more snow, a sharper render and a finer wind sim, up to `30`. If someone's frames get dangerously slow, their client scales the extras back by itself.
    * `left`, `right`: wind direction.
    * `calm`: no wind.
    * `gusty` / `steady`: gusts on or off. Gusts come in surges and sweep across the screen. Strong ones scour snow off the piles and blow it away.
    * `light`, `windy`, `strong`, `fierce`: wind strength. `fierce gusty` strips the piles the most.
    * `pile off` / `pile on`: whether snow settles on things (turning it off makes the piles crumble).
* Moving the mouse through the snow pushes it around and knocks piles off. New chat messages blow a gust through the chat.

#### `/padoru`
Spawns drifting "Padoru" (chibi Christmas anime) sprites across the screen.
* **Syntax:** `/padoru [level]`
* **Stop:** `/padoru off`
* **Parameters:**
    * `1` (Default): Low spawn rate, max 6 sprites.
    * `2`: Medium spawn rate, max 10 sprites.
    * `3`: High spawn rate, max 20 sprites.

#### `/orange`
Spawns floating orange emojis (🍊).
* **Syntax:** `/orange [level]`
* **Stop:** `/orange off`
* **Parameters:**
    * `1` to `5`: Increases spawn rate and max limit (Level 5 = 60 oranges).

#### `/wonderland`
Transforms the page into a Christmas theme. Adds a light rope, candy canes, Christmas trees, and a KFC bucket image to the layout.
* **Syntax:** `/wonderland`
* **Stop:** `/wonderland off`
* **Parameters:** None.

#### `/idol`
Adds a disco overlay with a disco ball, spotlights, and sparkles.
* **Syntax:** `/idol`
* **Stop:** `/idol off`
* **Parameters:** None.

#### `/companion`
Spawns a 3D desktop companion (VRM avatar) that lives on the page. On her own she stands on the video and chat boxes, walks around, jumps between them, sits on edges and dozes off, stretches, looks at your cursor, and sometimes dances a few bars. Anyone can drag her to pick her up and throw her; click to wave (or wake her up), double-click to dance, rub her head for a happy face. Commands tell her to do one thing, then she goes back to doing her own thing.

**Try another model** — In **Mod panel → Companion**, paste a public HTTPS link to a self-contained VRM file and click **Load VRM**. This sends `/companion load https://example.org/model.vrm` to the channel. Only share public links. Each viewer downloads the file, so use a trusted source. A model in the balancer's `Companions/` folder can use its regular balancer link.

The panel selects **Custom** automatically. Use the action buttons or `/companion custom dance`. A new link replaces only Custom. **Off** removes it from the screen, and **Spawn** recalls it until the page reloads. The link is temporary and viewers who join later may need the mod to load it again.

Haruhi and Taiga can both run alongside Custom. The first command loads the [companion bundle](vrm-dance/README.md), then downloads the shared dance and the selected model.

* **Syntax:** `/companion [model] [action]`
    * With a model (`/companion taiga dance`), the command goes to that companion only, and spawns her first if she isn't out.
    * Without a model (`/companion dance`), it goes to every companion that's out. If nobody is out, it spawns `haruhi`.
* **Stop:** `/companion off` removes them all. `/companion <model> off` removes just that one.
* **Actions:**
    * none: spawn her, or drop her back in from the top if she's already here (`drop` does the same)
    * `dance`: the full dance · `vibe`: a short random bit of it · `stop`: stop whatever she's doing
    * `wave` · `stretch` · `sit` · `sleep` (sit down and doze off) · `wake`
    * `walk` · `left` · `right` (walk to that end of the box she's on)
    * `jump` (to another box, or a hop if there's nowhere to go) · `hop`
    * `yeet`: throw her across the screen
    * Commands that need her on the ground wait until she lands.

#### `/heartbeat`
Creates a "low health" vignette effect (red edges) and plays a looping heartbeat sound.
* **Syntax:** `/heartbeat [seconds]`
* **Stop:** `/heartbeat off`
* **Parameters:**
    * `seconds`: (Optional) Duration to run. Defaults to 10 seconds.

#### `/geass`
Triggers a full-screen "Code Geass" eye animation sequence with a vignette and static effect.
* **Syntax:** `/geass`
* **Stop:** Automatically stops after animation completion (approx 4 seconds).
* **Parameters:** None.

#### `/banri`

Try **`/banri 1 100`** for a one-minute haunting. Banri appears right away, drifts upward and fades out. He returns in a different spot every 15–32 seconds.

* `/banri [minutes] [infection_rate]` defaults to 10 minutes and a 50% chance per viewer on each attempt, including the first. Use `100` to guarantee each appearance or `0` to stop.
* Send the command again to restart the timer with new settings. **`/banri off`** clears both the ghost and future visits.

#### `/loopy`

Send `/loopy` for a gentle wobble, `/loopy chaos` for faster tilting and rainbow text, or **`/loopy ego`** for Ego Death. Mods can switch modes while the effect is running or choose one under **Mod panel → Overlays → Loopy**.

* **Ego Death** builds for 52 seconds. Chat and video breathe in opposite directions, letters melt, colours separate and a kaleidoscope folds the page into a tunnel. The tunnel keeps moving at full intensity until you send **`/loopy off`**. Send it at any point and the effect unwinds over four seconds, with the breathing fading last.
* Move your pointer to bend the page. New chat messages send ripples across it. Native video can leave trails of past frames. Embedded players still bend with the page.
* **Esc** or **Exit Loopy** ends Ego Death immediately on your screen. Ego Death skips viewers with reduced motion enabled and uses simpler effects on slower devices.
* To preview without sending commands, serve the repo over HTTP and open [the Ego Death test page](tests/ego-test.html). Jump to **Peak** and click **Settle** to try the effect of `/loopy off`.

#### `/spinzaku`

**`/spinzaku`** launches Suzaku from a random edge. He ricochets off all four walls, picks up speed with every impact and flies out after 5–7 bounces. Up to five spins can run together.

* Choose **Bounce** or **Straight** under **Mod panel → Overlays**. For the original horizontal pass, send `/spinzaku straight`.
* Add a speed to either command. Use `vf` (very fast), `f` (fast), `n` (normal), `s` (slow) or `vs` (very slow). With a speed specified, he starts moving left. Prefix it with `r` to start moving right, as in `/spinzaku rf` or `/spinzaku straight rs`.
* **`/spinzaku off`** clears all active spins. Spinzaku skips viewers who prefer reduced motion.

[Try Ghost Banri and Spinzaku locally](tests/characters-test.html) over HTTP without sending anything to chat.

---

### Interactive & Utility Effects

#### `/erabe`
Spawns floating "erabe" text. If the command sender is a mod/admin, it also automatically creates a system poll titled "ERABE".
* **Syntax:** `/erabe [count] [seconds] [options_count]`
* **Stop:** `/erabe off`
* **Parameters:**
    * `count`: Number of "erabe" text elements to spawn (Max 15).
    * `seconds`: How long they last (Max 20).
    * `options_count`: How many options to add to the poll (Max 10).

#### `/wheel`
Renders a spinning SVG wheel on screen to make a random selection.
* **Syntax:** `/wheel [seed] [choice1, choice2, ...]`
* **Stop:** `/wheel off` (or waits for spin to finish).
* **Parameters:**
    * `seed`: A text seed for the random number generator (ensures deterministic spin).
    * `choices`: A comma or space-separated list of items to put on the wheel.

#### `/snowball`
**Anyone can use this one during a snowball fight.** Pelts one person with snowballs. They splat on that person's screen and knock snow off whatever they hit. Everyone else only sees the chat message.
* **Fights:** viewers can only throw while a mod has a snowball fight going. Outside a fight, viewers' snowballs don't land, and the thrower gets a note in their own chat saying so. Mods can throw any time.
    * `/snowball on` (or `start`) starts a fight. `/snowball off` (or `stop`, `end`) ends it. Mods only. Both are also in the mod panel.
    * Someone who joins mid-fight picks it up from the chat history, as long as the mod who started it is still in the channel and the message is still in the history. Otherwise they treat it as no fight until the next `/snowball on`.
    * To throw at someone actually named "on" or "off", use the `@`: `/snowball @on`.
* **Syntax:** `/snowball @user [quiet]` throws one snowball.
* **Mods only:**
    * `/snowball @user [count] [quiet]` throws a barrage (default 8, max 30).
    * `/snowball @everyone [count] [quiet]` pelts everyone in the channel.
* **Parameters:**
    * `user`: who gets hit (the `@` is optional).
    * `count`: how many snowballs (mods only; viewers always throw one).
    * `quiet`: no splat sound.
* **Limits:** each person can throw once a second at the same target. Up to 150 viewer snowballs can land on one person in 30 seconds. Mod throws don't count toward that total.
* **Leave the snowball fight** under chat immediately clears incoming snowballs and splats and stops the sounds. It blocks all future hits on your screen, including mod throws and `@everyone`. The channel remembers your choice in this browser. Click **Rejoin the snowball fight** during a fight to return with your previous sound setting.
* Mods can also choose On, No sound, or Off under **Snowballs → At me** in the mod panel.

#### `/punch`
Spawns a clickable character image. Clicking it plays a punch sound and updates a global server-side counter.
* **Syntax:** `/punch [character] [counter_id] [seconds]`
* **Stop:** `/punch off` (or waits for timer).
* **Parameters:**
    * `character`: Must be one of: `ami`, `nina`, `satanya`, `rolo`, `rossiu`, `shoe`, `hitlershoe`.
    * `counter_id`: A unique ID string to track clicks on the server.
    * `seconds`: How long the image remains on screen (Default/Max: 60).

#### `/arcade_theme`
Changes the UI to an "Arcade" fighting game style. It hooks into the polling system—if a poll is running, it turns the poll options into "Health Bars" at the top of the screen based on vote percentages.
* **Syntax:** `/arcade_theme`
* **Stop:** `/arcade_theme off`
* **Parameters:** None.

#### `/tlnote`
Displays a "TL Note:" banner at the top of the screen with custom text. Stays on screen based on estimated reading time (min 5 seconds).
* **Syntax:** `/tlnote [your text here]`
* **Stop:** `/tlnote off`
* **Parameters:** Any text following the command.

#### `/soundboard`
Plays a specific audio file from the server's `Media/soundboard/` directory.
* **Syntax:** `/soundboard [filename]`
* **Stop:** `/soundboard off` (Stops all currently playing sounds).
* **Parameters:**
    * `filename`: The name of the file (without `.mp3` extension).

#### `/presents`
Runs a specific "Presents" animation sequence involving a face animation and falling presents.
* **Syntax:** `/presents`
* **Stop:** `/presents stop`
* **Parameters:**
    * (empty): Starts the animation.
    * `update`: Refreshes the present image URLs from the server.
    * `cache`: Pre-loads images (technical).
