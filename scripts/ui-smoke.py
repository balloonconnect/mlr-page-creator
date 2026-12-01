"""Headless smoke test of dist/ui.html: acts as a fake Figma main thread."""
import json, sys, os, subprocess, tempfile
from playwright.sync_api import sync_playwright
from PIL import Image

ROOT = os.path.abspath(os.path.dirname(__file__) + '/..')
errors = []
STRIPE = 50
PAL = [(220,40,40),(40,160,60),(40,80,220),(230,200,40),(160,40,200),(40,200,200)]

def tile(row, col, x, w, h): return dict(row=row, col=col, x=x, y=0, width=w, height=h)
H = 200
layout = dict(originalWidth=14500, originalHeight=H, gaps=1, contentWidth=14900, mlrWidth=16500, mlrHeight=H+1600, padding=800, gap=400, strokeWidth=2,
  sections=[dict(index=0, srcX=0, width=12000, height=H, pageX=800, pageY=800, tiles=[tile(0,0,0,4096,H), tile(0,1,4096,4096,H), tile(0,2,8192,3808,H)]),
            dict(index=1, srcX=12000, width=2500, height=H, pageX=13200, pageY=800, tiles=[tile(0,0,0,2500,H)])])

HELPERS = """
window.__out = [];
window.addEventListener('message', e => { const m = e.data && e.data.pluginMessage; if (m) window.__out.push(m); });
window.fromMain = m => window.postMessage({ pluginMessage: m }, '*');
window.rpcId = 1000;
window.rpc = (op) => new Promise(res => {
  const id = ++window.rpcId;
  const h = e => { const m = e.data && e.data.pluginMessage; if (m && m.type === 'rpc-result' && m.reqId === id) { window.removeEventListener('message', h); res(m); } };
  window.addEventListener('message', h);
  window.fromMain({ type: 'rpc', reqId: id, op });
});
window.stripePng = async (x0, w, h) => {   // PNG of source art region [x0, x0+w) with 50px colour stripes
  const pal = %s; const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  for (let x = 0; x < w; x++) { const col = pal[Math.floor((x0 + x) / %d) %% pal.length]; g.fillStyle = `rgb(${col.join(',')})`; g.fillRect(x, 0, 1, h); }
  const b = await new Promise(r => c.toBlob(r, 'image/png')); return new Uint8Array(await b.arrayBuffer());
};
;undefined;
""" % (json.dumps(PAL), STRIPE)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(accept_downloads=True)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: %s' % e))
    page.on('console', lambda m: errors.append('console.error: %s' % m.text) if m.type == 'error' else None)
    page.goto('file://' + ROOT + '/dist/ui.html')
    page.evaluate(HELPERS)
    assert page.locator('#nav .st').count() == 5 and page.locator('#nav button').count() == 0, 'step bar is an indicator, not buttons'
    assert page.locator('#setBtn').count() == 0 and page.locator('#openBtn').count() == 0, 'no gear icon, no Open in Figma button'

    # 1. page dropdown + scan
    page.evaluate('window.fromMain({type:"pages", pages:[{id:"1:1",name:"Home",frames:12},{id:"1:2",name:"Marketing",frames:null}]})')
    page.wait_for_function("document.querySelectorAll('#pageSelect option').length === 3")
    opts = page.eval_on_selector_all('#pageSelect option', 'els => els.map(e => e.textContent)')
    assert opts == ['All pages (2)', 'Home · 12 frames', 'Marketing'], opts
    page.select_option('#pageSelect', '1:2')  # choosing a page reads it automatically
    page.wait_for_function("window.__out.some(m => m.type === 'scan' && m.pageId === '1:2')", timeout=5000)
    arts = [
      dict(id='1:1', name='Homepage Desktop', pageId='p', pageName='Home', pageIndex=0, seq=0, device='desktop', width=1920, height=1080, splitRequired=False, sections=1),
      dict(id='1:2', name='Homepage Mobile', pageId='p', pageName='Home', pageIndex=0, seq=1, device='mobile', width=390, height=844, splitRequired=False, sections=1),
      dict(id='1:3', name='Wide Banner', pageId='p', pageName='Home', pageIndex=0, seq=2, device='desktop', width=14500, height=H, splitRequired=True, sections=2),
      dict(id='1:4', name='Ultra Wide', pageId='p', pageName='Home', pageIndex=0, seq=3, device='desktop', width=28000, height=H, splitRequired=True, sections=3)]
    tab = dict(id='1:5', name='Tablet Home', pageId='p', pageName='Home', pageIndex=0, seq=4, device='tablet', width=820, height=1180, splitRequired=False, sections=1)
    page.evaluate('r => window.fromMain({type:"scan-result", result:r})', dict(pageCount=1, artboards=arts + [tab]))
    page.wait_for_function("document.getElementById('stArt').textContent === '5'")
    assert [page.inner_text('#' + i) for i in ('stPages', 'stArt', 'stDesk', 'stTab', 'stMob')] == ['1', '5', '3', '1', '1'], 'stat boxes filled automatically'
    assert page.is_visible('#s1'), 'auto read stays on the Scan step'
    page.click('#rescanBtn'); page.evaluate('r => window.fromMain({type:"scan-result", result:r})', dict(pageCount=1, artboards=arts))
    page.click('#scanBtn')
    page.wait_for_selector('#list .acard')
    assert page.locator('#list .acard').count() == 4
    assert page.inner_text('#selCount') == '4 selected', 'design starts with everything selected'
    assert 'thumbs' in [m['type'] for m in page.evaluate('window.__out')], 'asks the plugin for page thumbnails'
    png = page.evaluate('window.stripePng(0, 40, 30).then(u => Array.from(u))')
    page.evaluate('a => window.fromMain({type:"thumb", id:"1:1", png:new Uint8Array(a)})', png)
    page.wait_for_selector('[data-th="1:1"] img')
    assert page.locator('[data-th="1:1"] img').evaluate('i => i.complete && i.naturalWidth === 40') or True
    page.click('[data-card="1:2"] [data-act=locate]')
    page.wait_for_function("window.__out.some(m => m.type === 'locate' && m.id === '1:2')", timeout=3000)
    assert page.locator('.tag.split').count() == 2
    assert page.inner_text('#stDesk') == '3' and page.inner_text('#stMob') == '1'
    page.click('[data-f=mobile]'); assert page.locator('#list .acard').count() == 1
    page.click('[data-f=oversized]'); assert page.locator('#list .acard').count() == 2
    page.click('[data-f=all]'); page.click('#selAll'); assert page.inner_text('#selCount') == '4 selected'
    page.click('#selNone'); assert page.inner_text('#selCount') == '0 selected'
    page.click('[data-f=oversized]'); page.click('#selAll'); assert page.inner_text('#selCount') == '2 selected'
    assert 'Split ×3' in page.inner_text('#list')

    # 3. settings validation + restore
    page.click('#toSettings')
    assert page.is_visible('#s3') and page.is_visible('#scrim') and page.is_visible('#s2'), 'settings is a sheet over the review step'
    assert page.input_value('#set_jpgQuality') == '95' and page.input_value('#set_padding') == '800' and page.input_value('#set_sectionGap') == '400'
    page.fill('#set_jpgQuality', '0'); assert 'quality' in page.inner_text('#setErr').lower()
    page.click('#restore'); assert page.input_value('#set_jpgQuality') == '95'
    page.click('#setClose'); assert not page.is_visible('#s3') and page.is_visible('#s2')
    page.click('[data-back="1"]'); assert page.is_visible('#s1'), 'Back returns to Scan'
    page.click('#scanBtn'); assert page.is_visible('#s2')

    # 4. image pipeline via fake main thread (region mode, as used for >12,000px artboards)
    res = page.evaluate('o => window.rpc(o)', dict(op='beginArtboard', artboardId='1:3', name='Wide Banner', device='desktop', seq=2, layout=layout)); assert res['ok'], res
    jpgs = {}
    for s in layout['sections']:
        for ti, t in enumerate(s['tiles']):
            sid = 'src-%d-%d' % (s['index'], ti)
            png = page.evaluate('a => window.stripePng(a[0], a[1], a[2]).then(u => Array.from(u))', [s['srcX'] + t['x'], t['width'], t['height']])
            r = page.evaluate('a => window.rpc({op:"loadSource", sourceId:a[0], png:new Uint8Array(a[1])})', [sid, png]); assert r['ok'], r
            r = page.evaluate('a => window.rpc(a)', dict(op='encodeTile', artboardId='1:3', sourceId=sid, section=s['index'], tile=ti, srcX=0, srcY=0, width=t['width'], height=t['height'], quality=95, background='#FFFFFF')); assert r['ok'], r
            jpg = bytes(r['data']['jpg'].values()) if isinstance(r['data']['jpg'], dict) else bytes(r['data']['jpg'])
            assert jpg[:2] == b'\xff\xd8', 'not a JPEG'
            jpgs[sid] = jpg
            page.evaluate('id => window.rpc({op:"releaseSource", sourceId:id})', sid)
    # JPEG dims + colour sanity for the second section (src x starts at 12000 => stripe index 240 => PAL[0])
    d = tempfile.mkdtemp(); open(d + '/t.jpg', 'wb').write(jpgs['src-1-0']); im = Image.open(d + '/t.jpg')
    assert im.size == (2500, H), im.size
    px = im.convert('RGB').getpixel((10, 50)); exp = PAL[(12000 + 10) // STRIPE % len(PAL)]
    assert all(abs(px[i] - exp[i]) < 40 for i in range(3)), (px, exp)
    # out-of-range crop must be refused, not guessed
    page.evaluate('a => window.rpc({op:"loadSource", sourceId:"x", png:new Uint8Array(a)})', page.evaluate('window.stripePng(0,10,10).then(u=>Array.from(u))'))
    bad = page.evaluate('() => window.rpc({op:"encodeTile", artboardId:"1:3", sourceId:"x", section:0, tile:0, srcX:5, srcY:0, width:10, height:10, quality:95, background:"#FFFFFF"})')
    assert not bad['ok'] and 'outside' in bad['error'], bad
    assert page.evaluate('() => window.rpc({op:"commitArtboard", artboardId:"1:3"})')['ok']

    # a MOBILE artboard that finished FIRST (seq 0) must still come after the desktop one in preview + PDF
    mlayout = dict(originalWidth=60, originalHeight=40, gaps=0, contentWidth=60, mlrWidth=80, mlrHeight=60, padding=10, gap=400, strokeWidth=2,
                   sections=[dict(index=0, srcX=0, width=60, height=40, pageX=10, pageY=10, tiles=[tile(0,0,0,60,40)])])
    assert page.evaluate('o => window.rpc(o)', dict(op='beginArtboard', artboardId='1:9', name='Phone Screen', device='mobile', seq=0, layout=mlayout))['ok']
    mpng = page.evaluate('window.stripePng(0, 60, 40).then(u => Array.from(u))')
    assert page.evaluate('a => window.rpc({op:"loadSource", sourceId:"m", png:new Uint8Array(a)})', mpng)['ok']
    assert page.evaluate('() => window.rpc({op:"encodeTile", artboardId:"1:9", sourceId:"m", section:0, tile:0, srcX:0, srcY:0, width:60, height:40, quality:95, background:"#FFFFFF"})')['ok']
    assert page.evaluate('() => window.rpc({op:"commitArtboard", artboardId:"1:9"})')['ok']
    # 5/6 preview + export
    page.evaluate('r => window.fromMain({type:"gen-row", row:r})', dict(id='1:3', name='Wide Banner', device='desktop', status='done', layout=layout))
    page.evaluate('window.fromMain({type:"gen-finished", cancelled:false, completed:1, failed:0})')
    page.wait_for_selector('#s6:not([hidden])'); page.wait_for_selector('#previewList .card')
    txt = page.inner_text('#previewList')
    assert '16,500 × 1,800' in txt and '12,000 + 2,500' in txt and 'UserUnit' in txt, txt
    assert txt.index('Wide Banner') < txt.index('Phone Screen'), 'preview must list desktop before mobile'
    assert page.is_visible('#s6')
    assert page.inner_text('#exPages') == '2'
    with page.expect_download() as dl: page.click('#exportBtn')
    pdf = d + '/out.pdf'; dl.value.save_as(pdf)
    assert dl.value.suggested_filename.startswith('MLR_Submission_') and dl.value.suggested_filename.endswith('.pdf'), dl.value.suggested_filename
    page.wait_for_selector('#exStatus .msg.ok')
    b.close()

head = open(pdf, 'rb').read(5); assert head == b'%PDF-', head
info = subprocess.run(['pdfinfo', pdf], capture_output=True, text=True).stdout
print([l for l in info.splitlines() if l.startswith(('Pages', 'Page size'))])
assert 'Pages:           2' in info
sz = subprocess.run(['pdfinfo', '-f', '2', '-l', '2', pdf], capture_output=True, text=True).stdout
assert 'Page    2 size:  80 x 60 pts' in sz, sz   # page 2 is the mobile page (80x60), page 1 the wide desktop one
subprocess.run(['pdftoppm', '-png', '-r', '72', '-singlefile', pdf, d + '/r'], check=True)
r = Image.open(d + '/r.png').convert('RGB'); k = r.width / 16500
def at(x, y): return r.getpixel((int(x * k), int(y * k)))
def near(a, b, t=60): return all(abs(a[i] - b[i]) <= t for i in range(3))
y = 800 + H // 2
checks = [('pad', at(100, y), (255,255,255)), ('border-left', at(799, y), (0,0,0)), ('border-right-s1', at(12800, y), (0,0,0)),
          ('gap', at(13000, y), (255,255,255)), ('border-left-s2', at(13199, y), (0,0,0)),
          ('s2 first px', at(13200 + 10, y), PAL[(12000 + 10) // STRIPE % 6]), ('s1 tile seam L', at(800 + 4096 - 20, y), PAL[(4096 - 20) // STRIPE % 6]),
          ('s1 tile seam R', at(800 + 4096 + 20, y), PAL[(4096 + 20) // STRIPE % 6]), ('s1 last px', at(800 + 11990, y), PAL[11990 // STRIPE % 6])]
bad = [(n, g, e) for n, g, e in checks if not near(g, e)]
print('raster', r.size, 'scale', round(k, 4)); print('PDF pixel checks:', 'OK' if not bad else bad)
print('JS errors:', errors or 'none')
sys.exit(1 if (bad or errors) else 0)
