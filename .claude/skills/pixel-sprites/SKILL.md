---
name: pixel-sprites
description: Generate pixel-art game sprites/icons/tiles for this game with the local model (stable-diffusion.cpp + FLUX.2-klein 4B in ~/sd) and pixelize them into the game's palette. Use when the user asks to draw/generate/make/redesign a sprite, icon, item, decor, building, texture, tile or any pixel art, or says "use the local model". All new game art goes through this, never hand-drawn in a script.
---

# Pixel sprites with the local model

Everything runs locally from `miniapp/` (npm scripts: `sd:setup`, `sd:sprite`) (Windows, AMD RX 7600S 8 GB, Vulkan). Nothing is sent to a cloud service.

**The user's standing decision (2026-12-05):** every new sprite, texture or tile is generated with the local model, **FLUX.2-klein** (the default). Never hand-draw art pixel by pixel in a script, and don't switch models unless the user asks. Show candidates (sheet or an in-game-scale board) and let the user pick.

## 0. Make sure the model is installed
```
node scripts/sd-setup.mjs --check     # lists anything missing
node scripts/sd-setup.mjs             # downloads only what is missing (resumable, idempotent, checks free disk first)
node scripts/sd-setup.mjs --update    # newest stable-diffusion.cpp win-vulkan build
node scripts/sd-setup.mjs --zimage    # also Z-Image-Turbo (previous default, SD_MODEL=zimage)
node scripts/sd-setup.mjs --sdxl      # also the old SDXL fallback (SD_MODEL=sdxl)
```
Models live in `SD_HOME` (default `~/sd`), never in the repo. The C: drive is often nearly full: check free space before any download. A full disk also makes generation fail (no pagefile growth).

## 1. One-off sprite → pick the best seed
```
node scripts/sd-sprite.mjs "a red mushroom with white spots" --size 24x24
node scripts/sd-sprite.mjs "wooden barrel with iron bands" --size 32x40 --seeds 1,2,3,4,5,6 --name barrel --shadow
```
- Output: `art/sprite-ai/<name>/` (gitignored), raws in `raw-flux2/`, with `sheet.png` showing raw + pixelized ×6 per seed. **Look at the sheet** (Read the PNG) and choose.
- `--pick <seed> --to public/game/<path>.png` copies the chosen sprite into the game.
- `--pixelize` re-runs only the pixelizer on cached raws (instant): use it to tune `--flags "--tol 60 --main 0.5 --rotate -45 --colors 16"`.
- `--avoid "person, hand"` → appended as "Do not draw any …" (cfg 1, so a negative prompt does nothing; exclusions must be in the prompt text).
- **Always pass `--ref game` for island sprites** (2026-12-06). Without a reference, FLUX.2 draws fine textures (planks, shingles) at ~65 px. Squeezed into a 30–50 px sprite, they turn to mush with 250+ colours. The user called the result "terrible". `--ref game` feeds real atlas frames (the furnace, fish hut, e-bench and battery, scaled up by a whole number with nearest-neighbour) as a FLUX.2 reference image. The model then copies the chunky pixel size, flat shading and palette.
  - `--ref frames:a,b`: use other atlas frames as the reference.
  - `--ref <png>`: use your own reference image.
  - `--ref frames:lighthouse_3 --edit "same lighthouse but …"`: make a variant of an existing sprite. With `--edit`, the prompt is sent as-is.
  - Raws go to `raw-flux2-ref/`.
  - A reference run takes about 75 s per image, sometimes several minutes when VRAM is busy.
- Make machines roughly the size of the furnace (36×42). At 16–28 px nothing reads. Leave smoke and water spray to engine particles; the pixelizer strips them anyway.
- When several sprites must match (e.g. conveyor belt + crate), describe the same materials and colours in each prompt, then compose a board at game scale to compare.

## 2. Batch scripts for game content (use sd-lib's sdDraw/pixelize)
`sd-home-items.mjs` (home decor → `npm run gen:island`), `sd-wardrobe.mjs` (clothing icons), `sd-tools.mjs`, `sd-boat.mjs`.
Raw caches are reused (old ones were drawn with Z-Image). Pass `--redo` (where supported) or delete the raw to redraw with the current model.

## Prompting tips (FLUX.2-klein)
- Describe ONE object concretely: material, colors, shape, and key details. Natural sentences work better than tag lists. FLUX.2 follows layout instructions well ("straight horizontal… seen from directly above… filling the image from left to right").
- Hats/clothes tend to come out as a whole person wearing them, so say "on its own, not worn, no person".
- Long objects (tools, boats) may render upright. Fix that with `--flags "--rotate -45"`.
- Speed: 4 steps, ~35 s per 1024² image on the RX 7600S, so 4 seeds take ~2.5 min (Z-Image: ~2 min per image).
- VRAM: the browser/VS Code hold several GB, so sd-lib passes `--max-vram 3.5` (`SD_MAX_VRAM`) to stream weights from RAM. Without it: "cannot make enough memory available on Vulkan0".
- The model draws its own dark outline, so sd-lib drops `--outline` (`SD_OUTLINE=1` to force). The pixelizer strips pale ground shadows.
- No LoRA: every LoRA mode failed on 8 GB Vulkan (tested with Z-Image).
- Other models only on request: `SD_MODEL=zimage` (Z-Image-Turbo, 8 steps), `SD_MODEL=sdxl` (SDXL base Q4 + pixel-art-xl, 20 steps, real negative prompt).

## Rules
- Final sprites must go through `scripts/pixelize.py` (exact size, game palette from `public/game/walk/sprites.png`, outline). Never ship a raw 1024 image.
- On-body animated clothing layers are hand-authored in `scripts/hero-wear.mjs`. The model can't do them.
