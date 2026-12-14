# vrm-dance: the `/companion` desktop companion

This folder holds a 3D avatar that lives on the CyTube page. It loads a VRM model, plays MMD (`.vmd`) dance motion on it, and adds a small "desktop mate" brain: she walks, jumps between boxes, sits, sleeps, gets picked up and thrown, and dances.

## What happens when someone types `/companion`

1. A mod sends `/companion [model] [action]` in chat. Every viewer's `december.js` gets the chat message, and `CompanionEffect.handleCommand` runs on each of them.
2. The first time this happens, each viewer's browser downloads these in the background:
   - `vrm-dance/dist/vrm-companion.js` (about 750 KB), once for all companions. It's one self-contained ES module bundling three.js, three-vrm and our code. It's loaded with a dynamic `import()`. If the host serves `.js` with the wrong MIME type, `december.js` fetches it as text and imports it from a blob URL instead.
   - The model's `.vrm` (`Companions/model-lite.vrm` is about 13 MB, `taiga-lite.vrm` about 16 MB) and `Companions/motion.vmd` (about 1.4 MB).

   Nothing is downloaded until someone uses the command, so viewers who never see her pay nothing. After the first load the files sit in the browser cache, and later spawns in the same session reuse the loaded companion.
3. She drops in from the top of the screen. From then on she runs entirely in each viewer's browser, in a small transparent `<canvas>` (`canvas.c-vrm-companion`, `position: fixed`) that follows her around.
   - Her autonomous choices are random per viewer, so different viewers see her doing different things.
   - Commands are synced, because everyone gets the same chat message. Drags and throws are local to whoever does them.
4. `/companion off` (or the Effects off button / `/effects_stop`) disposes every companion's canvas, WebGL context and model. `/companion <model> off` disposes just that one.

## Checking companion assets

Make sure the server directory specified by `companionFolder` in [config.js](../config.js) contains both VRMs, the motion file and [loader.html](../Media/dance/loader.html). Check that their filenames match the config exactly. Keep the credits and original motion readme alongside them. The [motion credits](../Media/dance/CREDITS.md) include the author's request to notify them on redistribution.

The browser opens the configured loader in a hidden frame. After the balancer redirects it, the loader fetches a single sibling VRM or VMD on that replica and transfers the bytes to the parent. Replicas need to serve HTML inline, permit framing and scripts, and serve both binary extensions from that same directory. If you switch to a host with CORS, remove `replicaLoader` in [config.js](../config.js) to fetch the files directly.

## Models

Models live in `companion.models` in [config.js](../config.js). Several can be out at the same time, at most one of each. Each one is a separate `VrmCompanion` with its own canvas and WebGL context, and they all share the one bundle.

| Name | File | `heightPx` |
| --- | --- | --- |
| `haruhi` (default) | `Companions/model-lite.vrm` | 220 |
| `taiga` | `Companions/taiga-lite.vrm` | 195 |

`heightPx` is her on-screen height (to the top of her head). It's set per model so they stay roughly to scale next to each other.

`/companion <model> [action]` talks to that model only and spawns her if needed. `/companion [action]` with no model goes to every companion that's out, or spawns the default if nobody is.

### Adding a model

1. Get a `.vrm` (VRM 0.x or 1.0). VRoid Hub exports work as-is. MMD `.pmx` models need converting to VRM first.
2. If it's big, shrink its textures to 1024 px (the `-lite` files are made this way) and upload it to `public_videos/Companions/`.
3. For a permanent alias, add it to `companion.models` in [config.js](../config.js). The mod panel and test page read the same list. Pick `heightPx` from her height compared to Haruhi's.
4. Add its license to `Media/dance/CREDITS.md`.

## Commands

For a temporary model, use **Mod panel → Companion → Load VRM**. The link goes out in chat and can be read by clients. Use a public, self-contained binary VRM. Hosts outside the configured folder must allow anonymous cross-origin reads. The names `custom` and `load` are reserved.

Any command can name a model first (`/companion taiga dance`) to go to her only.

| Command | What she does |
| --- | --- |
| `/companion` | Spawn the default model, or drop everyone who's out back in from the top |
| `/companion load <https-url>` | Replace the temporary Custom model for current viewers |
| `/companion custom dance` | Dance with the loaded model |
| `/companion <model>` | Spawn that model, or drop her back in |
| `/companion off` | Remove them all |
| `/companion <model> off` | Remove that one |
| `dance` / `vibe` | Full dance / short random part of it |
| `stop` | Stop whatever she's doing |
| `wave`, `stretch` | One-shot gestures |
| `sit`, `sleep`, `wake` | Sit on the edge of the box, doze off, wake up |
| `walk`, `left`, `right` | Walk somewhere / to the left or right end of the box she's on |
| `jump`, `hop` | Jump to another box (hop in place if there's none) / hop in place |
| `yeet` | Throw her across the screen |
| `drop` | Same as plain `/companion` when she's already here |

Ground actions wait until she has landed. Unknown actions are ignored, with a console warning. Aliases such as `nap`, `hi`, `throw` and `spawn` are listed in `ACTION_ALIASES` in `vrm-companion.js`.

## Interaction

- **Mouse:**
  - Drag to pick her up; she swings from where you grabbed her. Let go while moving and she gets thrown.
  - Click: wave, or wake her if she's dozing.
  - Double-click: dance, or stop dancing.
  - Rub her head: happy face.
- **Click-through:** the canvas only takes mouse events when the cursor is over one of her pixels. It does this by reading back the alpha under the cursor after each frame, so the rest of the page stays clickable.
- **Platforms:** she stands on the top edges of these elements, plus the bottom of the window:
  - `#videowrap`, `#chatwrap`, `#chatline` (the chat input bar), `#userlist`, `#playlistrow .well` and `#pollwrap .well`
  - anything with a `data-companion-platform` attribute

  She rescans them once a second, so layout changes and scrolling are picked up.
- **Staying out of the way:**
  - She never lands, walks or stands in front of the video player or the chat input (`opts.keepClear`). Platforms are split around them. Standing or sitting on top of the chat input is fine.
  - When she drops in, she aims above a spot where she'll be fully visible. Her own jumps only target spots like that.
  - Most viewers scroll down past the MOTD to the video, which cuts her off if she's on a box near the top. If she stays mostly off screen, or ends up in front of the video, for over a second, she moves. She walks to a clear part of her box, jumps to a fully visible one, or hops down, dropping through the box she was on.
  - If she's on the bottom of the window and there's nowhere better to go, she stays where she is and looks again 8 seconds later. Before, she'd hop in place every second or so.
  - Scrolled down so the video and chat fill the window, the tops of those boxes are off screen and the bottom of the window is all video and chat input. She ends up on top of the chat input bar.

## Files

| File | What it is |
| --- | --- |
| `vrm-dance.js` | `VrmDancer`: VMD parser, MMD→VRM bone retargeting, analytic leg IK, Bezier interpolation, expression morphs |
| `vrm-companion.js` | `VrmCompanion extends VrmDancer`: the companion. It covers the canvas overlay, physics, behaviour state machine, procedural poses, dragging and commands (`act()`) |
| `dist/vrm-companion.js` | Built bundle that `december.js` loads. **Commit it after every change** |
| `package.json` | Pins three 0.169.0, @pixiv/three-vrm 3.4.2 and esbuild for the build |
| `../tests/vrm-companion-test.html` | Mock CyTube layout with buttons for every action |
| `../tests/vrm-dance-test.html` | The original "walk on, dance, walk off" demo (no companion behaviour) |

## Building

```sh
cd vrm-dance
npm install
npm run build   # writes dist/vrm-companion.js
```

## Testing locally

```sh
python3 -m http.server 8000         # from the repo root
open http://localhost:8000/tests/vrm-companion-test.html
```

The test pages use the configured balancer. For a local test before upload, unpack the `Companions/` folder into the repository root and temporarily set `companionFolder` to `new URL('./Companions/', import.meta.url).href` in `config.js`. Restore the balancer URL before publishing.

## Swapping the dance

Point `companion.motion` in [config.js](../config.js) at another `.vmd`. Every model shares it. Motions made for standard MMD bone names should work. To add a model, see [Adding a model](#adding-a-model).
