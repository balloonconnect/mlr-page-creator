"""Layout check: no horizontal overflow, sticky action bar visible, on every screen at 480x720 (and 420x480)."""
import os, sys
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.dirname(__file__) + '/..')
LONG = 'Homepage_Desktop_Final_v12_Approved_For_MLR_Submission_Including_Very_Long_Campaign_Name_2026_Q4_Variant_B_' * 2
arts = [dict(id=f'1:{i}', name=(LONG if i % 5 == 0 else f'Artboard {i}'), pageId='p', pageName='Home', pageIndex=0, seq=i,
             device='desktop' if i % 3 else 'mobile', width=1920, height=1080, splitRequired=i % 7 == 0, sections=2 if i % 7 == 0 else 1) for i in range(60)]
bad = []
shots = os.environ.get('SHOTS')
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    for (w, h) in [(500, 800), (480, 720), (420, 480)]:
        page = b.new_page(viewport={'width': w, 'height': h})
        page.on('pageerror', lambda e: bad.append(f'pageerror {e}'))
        page.goto('file://' + ROOT + '/dist/ui.html')
        page.evaluate("window.fromMain = m => window.postMessage({ pluginMessage: m }, '*'); undefined;")
        page.evaluate('r => window.fromMain({type:"scan-result", result:r})', dict(pageCount=1, artboards=arts))
        page.wait_for_selector('#list .acard')
        page.evaluate('a => window.fromMain({type:"gen-progress", artboard:a, operation:"Exporting", percent:40, completed:24, failed:1, total:60})', LONG)
        def check(label):
            r = page.evaluate("""() => { const m = document.getElementById('main'); const vis = [...document.querySelectorAll('section:not([hidden]) .actions button:not([hidden])')];
              const a = document.querySelector('section:not([hidden]) .actions').getBoundingClientRect();
              return { sw: m.scrollWidth, cw: m.clientWidth, bodyW: document.body.scrollWidth, winW: innerWidth, aBottom: a.bottom, aTop: a.top, winH: innerHeight, btns: vis.map(x => { const q = x.getBoundingClientRect(); return [q.left, q.right]; }) }; }""")
            ok = r['sw'] <= r['cw'] and r['bodyW'] <= r['winW'] and r['aBottom'] <= r['winH'] + 1 and r['aTop'] >= 0 and all(l >= 0 and rt <= r['winW'] for l, rt in r['btns'])
            if not ok: bad.append(f'{w}x{h} {label}: {r}')
            if shots: page.screenshot(path=f'{shots}/{w}x{h}_{label}.png')
        for s in (1, 2, 3, 4, 6):
            page.evaluate(f"document.querySelectorAll('section').forEach((x,i)=>x.hidden = x.id !== 's{s}'); document.getElementById('main').scrollTop = 0;")
            check(f's{s}')
            page.evaluate("document.getElementById('main').scrollTop = 99999")
            check(f's{s}_bottom')
        page.close()
    b.close()
print('\n'.join(bad) or 'LAYOUT OK: no overflow, action bars visible on all screens')
sys.exit(1 if bad else 0)
