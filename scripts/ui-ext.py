"""Plugin UI imports the zip made by the browser extension (run scripts/ext-test.py first -> /tmp/ext-package.zip), then MLR build + PDF."""
import json, os, subprocess
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.dirname(__file__) + '/..')
HELPERS = open(ROOT + '/scripts/ui-helpers.js').read()
def layouts(items, settings):
    r = subprocess.run(['npx', 'tsx', 'scripts/layouts.ts'], cwd=ROOT, input=json.dumps(dict(items=items, settings=settings)), capture_output=True, text=True); assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_context(accept_downloads=True, viewport={'width': 520, 'height': 760}).new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto('file://' + ROOT + '/dist/ui.html'); page.evaluate(HELPERS); page.check('input[name=src][value=web]')
    assert page.locator('#w_url, #h_connect, #quickGo, #startScan').count() == 0
    page.set_input_files('#pkgFile', '/tmp/ext-package.zip')
    page.wait_for_selector('#w3:not([hidden])', timeout=60000)
    print('pages', page.inner_text('#rP'), 'D/T/M', page.inner_text('#rD'), page.inner_text('#rT'), page.inner_text('#rM'), 'interactions', page.inner_text('#rI'))
    assert int(page.inner_text('#rD')) >= 8 and int(page.inner_text('#rM')) >= 8
    page.click('#rTabs [data-t=map]'); t = page.inner_text('#rBody'); assert 'Orphan' in t and 'missing-page' in t and 'External' in t
    page.click('#rTabs [data-t=pages]'); page.click('#rNone')
    for i in range(3): page.locator('#rBody [data-pg]').nth(i).check()
    n = int(page.inner_text('#rSel').split()[0]); print('selected', n); assert n >= 3
    page.click('#rNext'); page.click('#settingsNext')  # Done on the sheet starts the build
    page.wait_for_function("window.__out.some(m => m.type === 'web-generate')", timeout=20000)
    gen = [m for m in page.evaluate('window.__out') if m['type'] == 'web-generate'][-1]; items = gen['items']; assert len(items) == n
    def build(items, settings):
        L = layouts(items, settings); LAY = lambda it, st: L[it['id']]
        done = 0
        for it in items:
            iid = it['id']
            r = page.evaluate('o => window.rpc(o)', dict(op='beginWeb', itemId=iid, name=it['frameName'], device=it['device'], seq=it['seq'], layout=LAY(it, settings))); assert r['ok'], r
            lay = LAY(it, settings)
            sid = 'web-' + iid
            r = page.evaluate('o => window.rpc(o)', dict(op='loadWebSource', sourceId=sid, itemId=iid)); assert r['ok'], r
            for sec in lay['sections']:
                for ti, t in enumerate(sec['tiles']):
                    r = page.evaluate('o => window.rpc(o)', dict(op='encodeTile', artboardId=iid, sourceId=sid, section=sec['index'], tile=ti, srcX=sec['srcX'] + t['x'], srcY=sec['srcY'] + t['y'], width=t['width'], height=t['height'], quality=settings['jpgQuality'], background=settings['background'])); assert r['ok'], r
            page.evaluate('o => window.rpc(o)', dict(op='releaseSource', sourceId=sid))
            r = page.evaluate('o => window.rpc(o)', dict(op='commitWeb', itemId=iid)); assert r['ok'], r
            done += 1
        page.evaluate('window.fromMain({type:"web-finished", cancelled:false, completed:%d, failed:0})' % done)
    build(items, gen['settings'])
    page.wait_for_function("window.__out.filter(m => m.type === 'web-generate').length >= 2", timeout=20000)
    g2 = [m for m in page.evaluate('window.__out') if m['type'] == 'web-generate'][-1]; build(g2['items'], gen['settings'])
    page.wait_for_function("window.__out.some(m => m.type === 'web-sitemap')", timeout=20000)
    for w in ('sitemap', 'inventory'): page.evaluate('window.fromMain({type:"web-output", what:"%s", ok:true, message:""})' % w)
    page.wait_for_selector('#s6:not([hidden])', timeout=10000)
    with page.expect_download(timeout=240000) as dl: page.click('#exportBtn')
    dl.value.save_as('/tmp/ext.pdf')
    pn = int([l for l in subprocess.run(['pdfinfo', '/tmp/ext.pdf'], capture_output=True, text=True).stdout.splitlines() if l.startswith('Pages:')][0].split()[1]); npg = len(items); assert pn == npg, (pn, npg)
    assert not errors, errors
    print('UI EXT IMPORT PASSED, PDF pages', pn); b.close()
