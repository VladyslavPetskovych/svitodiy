/**
 * Спільне для скриптів, що малюють локальною моделлю (stable-diffusion.cpp, Vulkan):
 * намалювати сиру картинку 1024×1024 і «спіксельувати» її в спрайт гри (scripts/pixelize.py).
 *
 * Моделі (встановлює node scripts/sd-setup.mjs у SD_HOME, типово ~/sd):
 *   flux2 (типово з 2026-12-05) — FLUX.2-klein 4B Q8_0 (Apache-2.0) + Qwen3-4B як текстовий енкодер + flux2-vae:
 *                     4 кроки, ~35 с на картинку; найточніше слухає промпт (на конвеєрі всі 4 сіди — те, що просили,
 *                     у Z-Image — 1 з 4). cfg 1 → негативний промпт не діє, тож «чого не малювати» пишемо словами в промпті.
 *                     Обрано гравцем-автором: малюємо нею завжди, решта — лише якщо попросить.
 *   zimage          — Z-Image-Turbo Q6_K (SD_MODEL=zimage, той самий енкодер): 8 кроків, ~2 хв; попередня основна.
 *   sdxl            — стара SDXL base Q4 + pixel-art-xl (SD_MODEL=sdxl), запасна.
 *
 * Пам'ять відеокарти: браузер і VS Code тримають кілька ГБ VRAM, тож ваги не влазять цілком. --max-vram (SD_MAX_VRAM,
 * типово 3.5 ГБ) змушує sd-cli довантажувати ваги частинами з RAM — інакше «cannot make enough memory available on Vulkan0».
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const SD = process.env.SD_HOME ?? join(homedir(), 'sd')
export const MODEL = process.env.SD_MODEL ?? 'flux2'

export const STYLE = 'pixel art, single object, centered, game asset sprite, plain flat white background <lora:pixel-art-xl:1>'
export const NEGATIVE = 'blurry, photo, 3d render, floor, room, wall, shadow on background, text, watermark, frame border, multiple objects, cropped, cut off'

/** Z-Image: стиль на початку (тригер LoRA «Pixel art style.»), заборони — у кінці звичайними реченнями. */
const Z_STYLE =
  'Pixel art. A single game item sprite, retro 16-bit video game asset, crisp chunky pixels, limited palette, ' +
  'bold dark outline, simple flat shading, the whole object fully visible and centered, isolated on a plain pure white background.'
const Z_AVOID = 'Nothing else in the picture: no floor, no ground shadow, no scenery, no text, no border.'
/**
 * Ваги Z-Image (SD_ZIMAGE — інший файл у models/). LoRA тут навмисно немає: Z-Image і так малює чистий піксель-арт,
 * а на 8 ГБ Vulkan LoRA не влазить (at_runtime — бракує VRAM; immediately — K-кванти не вміють CPY, Q5_0 — бракує VRAM).
 */
const Z_WEIGHTS = process.env.SD_ZIMAGE ?? 'z_image_turbo-Q6_K.gguf'

/** Негативний промпт SDXL → речення для Z-Image (без людей тощо). Лише найважливіші слова. */
function avoidSentence(negative) {
  const extra = negative
    .split(',')
    .map((s) => s.trim())
    .filter((w) => w && !NEGATIVE.includes(w))
  return extra.length ? `${Z_AVOID} Do not draw any ${extra.join(', ')}.` : Z_AVOID
}

/** Увага (flash attention у дифузійній моделі) і бюджет VRAM — для zimage і flux2. */
const LOW_VRAM = ['--flash-attn', 'off,diffusion=on', '--offload-to-cpu', '--max-vram', process.env.SD_MAX_VRAM ?? '3.5']

/**
 * Промпт, коли модель бачить справжні спрайти гри (ref): малювати в їхньому стилі, а не копіювати їх.
 * Без цього FLUX.2 малює дрібні текстури (дошки, черепиця), які в 30–50 px спрайті стають кашею.
 */
const REF_STYLE =
  'Pixel art game sprite in exactly the same style as the reference image: the same big chunky pixel size, ' +
  'the same limited warm colour palette, the same flat shading and the same dark brown outline, the same front view seen slightly from above. ' +
  'Draw ONE new object, alone and centered, on a plain pure white background:'
const REF_AVOID = 'Do not copy the objects from the reference. No ground, no scenery, no text.'

function argsFor(prompt, raw, { seed, negative, width, height, steps, ref = [], edit = false }) {
  // FLUX.2-klein 4B: дистильована, 4 кроки, cfg 1 — промпт як у Z-Image; текстовий енкодер — той самий Qwen3-4B.
  // ref — справжні спрайти гри як зразок стилю (-r); edit — змінити сам зразок (промпт як є, напр. «той самий маяк, але…»).
  if (MODEL === 'flux2')
    return [
      '--diffusion-model', join(SD, 'models', process.env.SD_FLUX2 ?? 'flux-2-klein-4b-Q8_0.gguf'),
      '--llm', join(SD, 'models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'),
      '--vae', join(SD, 'models/flux2-vae.safetensors'),
      ...ref.flatMap((r) => ['-r', r]),
      '-p', edit ? prompt : ref.length ? `${REF_STYLE} ${prompt}. ${REF_AVOID}` : `${Z_STYLE} ${prompt}. ${avoidSentence(negative)}`,
      '--cfg-scale', '1', '--steps', String(steps ?? 4), '--sampling-method', 'euler',
      ...LOW_VRAM,
      '-W', String(width), '-H', String(height), '--seed', String(seed),
      '-o', raw,
    ]
  if (MODEL === 'sdxl')
    return [
      '-m', join(SD, 'models/sdxl-base-Q4_0.gguf'),
      '--vae', join(SD, 'models/sdxl_vae_fp16fix.safetensors'),
      '--lora-model-dir', join(SD, 'lora'),
      '-p', `${STYLE}, ${prompt}`,
      '-n', negative,
      '-W', String(width), '-H', String(height), '--steps', String(steps ?? 20), '--cfg-scale', '6', '--seed', String(seed),
      '-o', raw,
    ]
  return [
    '--diffusion-model', join(SD, 'models', Z_WEIGHTS),
    '--llm', join(SD, 'models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf'),
    '--vae', join(SD, 'models/ae.safetensors'),
    '-p', `${Z_STYLE} ${prompt}. ${avoidSentence(negative)}`,
    '--cfg-scale', '1', '--steps', String(steps ?? 8),
    ...LOW_VRAM,
    '-W', String(width), '-H', String(height), '--seed', String(seed),
    '-o', raw,
  ]
}

/** Намалювати prompt у raw (PNG, типово 1024×1024). true — вийшло. */
export function sdDraw(prompt, raw, { seed = 11, negative = NEGATIVE, width = 1024, height = 1024, steps, ref = [], edit = false } = {}) {
  const t0 = Date.now()
  const exe = join(SD, 'bin/sd-cli.exe')
  if (!existsSync(exe)) {
    console.error(`немає ${exe} — спершу: node scripts/sd-setup.mjs`)
    return false
  }
  if (ref.length && MODEL !== 'flux2') console.warn(`зразок (ref) уміє лише flux2 — ${MODEL} малює без нього`)
  const r = spawnSync(exe, argsFor(prompt, raw, { seed, negative, width, height, steps, ref, edit }), {
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
  })
  if (r.status !== 0 || !existsSync(raw)) {
    console.error(`модель упала: ${raw}\n${r.stderr?.slice(-800)}`)
    return false
  }
  console.log(`${raw}: намальовано (${MODEL}) за ${Math.round((Date.now() - t0) / 1000)} с`)
  return true
}

/**
 * Зразок стилю для ref: кадри атласу гри (sprites.png), збільшені ×scale без згладжування, на білому 1024×1024.
 * Типово — машини з розділу «Електрика» (піч, хата, верстат, акумулятор): той самий піксель і палітра.
 * @param {string} out PNG
 * @param {string[]} [frames] кадри з atlas.json
 */
export function styleRef(out, frames = ['furnace_on', 'fish_hut_2_on', 'e_bench_on', 'battery_3'], scale = 8) {
  const py = `
import json, sys
from PIL import Image
root, out, scale, keys = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4].split(',')
a = json.load(open(root + '/src/game/walk/atlas.json'))['frames']
s = Image.open(root + '/public/game/walk/sprites.png').convert('RGBA')
ims = [s.crop((a[k]['x'], a[k]['y'], a[k]['x'] + a[k]['w'], a[k]['y'] + a[k]['h'])) for k in keys]
scale = max(1, min(scale, 976 // max(max(i.width, i.height) for i in ims)))  # цілий масштаб — пікселі рівні
ims = [i.resize((i.width * scale, i.height * scale), Image.NEAREST) for i in ims]
b = Image.new('RGBA', (1024, 1024), (255, 255, 255, 255))
x = y = 24; row = 0
for i in ims:
    if x + i.width > 1000: x, y, row = 24, y + row + 24, 0
    b.alpha_composite(i, (x, min(y, 1024 - i.height)))
    x += i.width + 24; row = max(row, i.height)
b.convert('RGB').save(out)
`
  return spawnSync('python', ['-I', '-c', py, ROOT, out, String(scale), frames.join(',')], { stdio: 'inherit' }).status === 0
}

/** Сира картинка → спрайт size ('WxH') з контуром / тінню (flags — прапорці pixelize.py). */
export function pixelize(raw, out, size, flags = [], { preview = true } = {}) {
  // Z-Image сам малює темний контур — ще один від pixelize.py робить спрайт важким («подвійний» контур). SD_OUTLINE=1 — повернути.
  if ((MODEL === 'zimage' || MODEL === 'flux2') && !process.env.SD_OUTLINE) flags = flags.filter((f) => f !== '--outline')
  const extra = preview ? ['--preview', '6'] : []
  const p = spawnSync('python', ['-I', join(ROOT, 'scripts/pixelize.py'), raw, out, '--size', size, '--grid', '--main', '0.3', '--tol', '50', ...flags, ...extra], {
    stdio: 'inherit',
  })
  return p.status === 0
}
