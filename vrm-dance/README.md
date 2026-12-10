# vrm-dance: the `/companion` desktop companion

This folder holds a 3D avatar that lives on the CyTube page. It loads a VRM model, plays MMD (`.vmd`) dance motion on it, and adds a small "desktop mate" brain: she walks, jumps between boxes, sits, sleeps, gets picked up and thrown, and dances.

## What happens when someone types `/companion`

1. A mod sends `/companion [action]` in chat. Every viewer's `december.js` gets the chat message, and `CompanionEffect.handleCommand` runs on each of them.
2. The first time this happens, each viewer's browser downloads two files in the background:
   - `vrm-dance/dist/vrm-companion.js` (about 750 KB). It's one self-contained ES module bundling three.js, three-vrm and our code. It's loaded with a dynamic `import()`. If the host serves `.js` with the wrong MIME type, `december.js` fetches it as text and imports it from a blob URL instead.
   - `Media/dance/model-lite.vrm` (about 13 MB) and `Media/dance/motion.vmd` (about 1.4 MB).

   Nothing is downloaded until someone uses the command, so viewers who never see her pay nothing. After the first load the files sit in the browser cache, and later spawns in the same session reuse the loaded companion.
3. She drops in from the top of the screen. From then on she runs entirely in each viewer's browser, in a small transparent `<canvas>` (`canvas.c-vrm-companion`, `position: fixed`) that follows her around.
   - Her autonomous choices are random per viewer, so different viewers see her doing different things.
   - Commands are synced, because everyone gets the same chat message. Drags and throws are local to whoever does them.
4. `/companion off` (or the Effects off button / `/effects_stop`) disposes the canvas, the WebGL context and the model.

## Commands

| Command | What she does |
| --- | --- |
| `/companion` | Spawn, or drop back in from the top if she's already here |
| `/companion off` | Remove her |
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
  - `#videowrap`, `#chatwrap`, `#userlist`, `#playlistrow .well` and `#pollwrap .well`
  - anything with a `data-companion-platform` attribute

  She rescans them once a second, so layout changes and scrolling are picked up.
- **Staying out of the way:**
  - She never lands, walks or stands in front of the video player or the chat input (`opts.keepClear`). Platforms are split around them.
  - When she drops in, she aims above a spot where she'll be fully visible. Her own jumps only target spots like that.
  - Most viewers scroll down past the MOTD to the video, which cuts her off if she's on a box near the top. If she stays mostly off screen, or ends up in front of the video, for over a second, she moves. She walks to a clear part of her box, jumps to a fully visible one, or hops down, dropping through the box she was on.
  - Scrolled to the video at 1280×800, she usually ends up on the bottom edge of the window, or on a box under the chat, beside the video rather than over it.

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

ES modules don't load from `file://`, so this needs a local server.

## Swapping the model or dance

Point `CompanionEffect.MODEL_URL` / `DANCE_URL` in `december.js` at another `.vrm` (VRM 0.x or 1.0) and `.vmd`. Motions made for standard MMD bone names should work. The test pages have file pickers for trying a model or motion before committing it.
