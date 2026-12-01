"""Test helper: builds striped source art, crops JPG tiles per plan, and verifies rasterised PDF pixels."""
import json, sys, os
from PIL import Image

STRIPE = 50
def colour(i):
    pal = [(220,40,40),(40,160,60),(40,80,220),(230,200,40),(160,40,200),(40,200,200)]
    return pal[i % len(pal)]

def source(w, h):
    im = Image.new('RGB', (w, h))
    px = im.load()
    for x in range(w):
        c = colour(x // STRIPE)
        for y in range(h):
            px[x, y] = c
    return im

def tiles(planfile, outdir, quality):
    plan = json.load(open(planfile))
    L = plan['layout']
    src = source(L['originalWidth'], L['originalHeight'])
    os.makedirs(outdir, exist_ok=True)
    for s in L['sections']:
        for ti, t in enumerate(s['tiles']):
            x0 = s['srcX'] + t['x']; y0 = s.get('srcY', 0) + t['y']
            im = src.crop((x0, y0, x0 + t['width'], y0 + t['height']))
            im.save(f"{outdir}/s{s['index']}t{ti}.jpg", quality=quality)

def close(a, b, tol=28):
    return all(abs(a[i] - b[i]) <= tol for i in range(3))

def check(png, planfile):
    plan = json.load(open(planfile))
    L = plan['layout']; sw = L['strokeWidth']
    im = Image.open(png).convert('RGB')
    assert im.size == (L['mlrWidth'], L['mlrHeight']), f"raster size {im.size} != {(L['mlrWidth'], L['mlrHeight'])}"
    errs = []
    white = (255, 255, 255); black = (0, 0, 0)
    # corners / outer padding are white
    for p in [(0, 0), (im.width - 1, im.height - 1), (L['padding'] // 2, im.height // 2)]:
        if not close(im.getpixel(p), white, 6): errs.append(f'padding not white at {p}: {im.getpixel(p)}')
    for s in L['sections']:
        x0, y0, w, h = s['pageX'], s['pageY'], s['width'], s['height']
        # border sits OUTSIDE image area, sw thick
        for p in [(x0 - 1, y0 + h // 2), (x0 + w, y0 + h // 2), (x0 + w // 2, y0 - 1), (x0 + w // 2, y0 + h)]:
            if sw and not close(im.getpixel(p), black, 40): errs.append(f'border missing at {p}: {im.getpixel(p)}')
        # first/last image pixel columns carry the exact source stripe colour (no missing/dup content)
        for sx in [0, 1, w // 2, w - 2, w - 1]:
            src_x = s['srcX'] + sx
            # sample stripe centre-ish to dodge JPEG ringing at stripe edges
            if src_x % STRIPE in (0, STRIPE - 1) and 0 < sx < w - 1: continue
            got = im.getpixel((x0 + sx, y0 + h // 2)); exp = colour(src_x // STRIPE)
            if not close(got, exp, 60): errs.append(f'section {s["index"]} x={sx} (src {src_x}) got {got} expected {exp}')
        # tile seams: sample both sides of each internal tile boundary
        for t in s['tiles']:
            for bx in (t['x'] + t['width'],):
                if bx < w:
                    for d in (-3, 2):
                        sx = bx + d; src_x = s['srcX'] + sx
                        got = im.getpixel((x0 + sx, y0 + h // 2)); exp = colour(src_x // STRIPE)
                        if src_x % STRIPE >= 4 and src_x % STRIPE <= STRIPE - 4 and not close(got, exp, 60):
                            errs.append(f'seam mismatch section {s["index"]} x={sx}: {got} vs {exp}')
    # gap between sections is white (between the two borders)
    for a, b in zip(L['sections'], L['sections'][1:]):
        gx = (a['pageX'] + a['width'] + sw + b['pageX'] - sw) // 2
        if not close(im.getpixel((gx, im.height // 2)), white, 6): errs.append(f'gap not white at x={gx}')
    print('OK' if not errs else '\n'.join(errs))
    sys.exit(1 if errs else 0)

if __name__ == '__main__':
    if sys.argv[1] == 'tiles': tiles(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    else: check(sys.argv[2], sys.argv[3])
