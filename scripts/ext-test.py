"""Browser extension e2e: load the unpacked extension in real Chrome, scan the fixture site, check the package."""
import json, os, subprocess, sys, tempfile, zipfile, time
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.dirname(__file__) + '/..')
EXT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/extdist'
DECOY = os.environ.get('DECOY')  # another extension that hijacks new windows (real-world: new-tab managers)
LOAD = EXT + (',' + DECOY if DECOY else '')
srv = subprocess.Popen(['npx', 'tsx', 'tests/serve.ts'], cwd=ROOT + '/companion', stdout=subprocess.PIPE, text=True)
info = json.loads(srv.stdout.readline())
try:
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path='/usr/bin/google-chrome', headless=False,
            args=['--no-sandbox', f'--disable-extensions-except={LOAD}', f'--load-extension={LOAD}', '--disable-features=DisableLoadExtensionCommandLineSwitch'],
            accept_downloads=True, no_viewport=True)
        time.sleep(3)
        sws = [w for w in ctx.service_workers if w.url.endswith('/background.js')]
        sw = sws[0] if sws else ctx.wait_for_event('serviceworker', timeout=15000)
        eid = sw.url.split('/')[2]; print('extension id', eid)
        page = ctx.new_page(); errs = []
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.goto(f'chrome-extension://{eid}/app.html')
        page.fill('#url', info['fixture'] + '/robots.txt')
        page.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
        page.fill('#o_pages', '40'); page.fill('#o_delay', '0'); page.fill('#o_depth', '3')
        page.check('#t_dark'); page.uncheck('#d_tablet')
        page.click('#start')
        t0 = time.time()
        while time.time() - t0 < 1700:
            if page.locator('#dl:not([hidden]), #done .err').count(): break
            if int(time.time() - t0) % 30 == 0: print(int(time.time() - t0), 's |', page.inner_text('#now')[:90], '|', page.inner_text('#log').split(chr(10))[-1][:150], flush=True)
            time.sleep(1)
        page.wait_for_selector('#dl:not([hidden]), #done .err', timeout=20000)
        if page.locator('#done .err').count(): print('SCAN ERROR:', page.inner_text('#done'), '|', page.inner_text('#log')); raise SystemExit(1)
        with page.expect_download(timeout=60000) as dl:
            page.click('#dl')
        path = '/tmp/ext-package.zip'; dl.value.save_as(path)
        print(page.inner_text('#done')[:300]); log = page.inner_text('#log'); print(log[-400:])
        z = zipfile.ZipFile(path); pkg = json.loads(z.read('scan.json')); names = z.namelist()
        its = pkg['items']; pages = pkg['pages']
        print('pages', len(pages), 'items', len(its), 'images', len([n for n in names if n.startswith('images/')]), 'notes', len(pkg['notes']))
        by = lambda d, t=None: len([i for i in its if i['device'] == d and i['shotType'] == (t or 'full')])
        print('full D/T/M', by('desktop'), by('tablet'), by('mobile'), 'interactions', len([i for i in its if i['shotType'] == 'interaction']))
        urls = [x['url'] for x in pages]
        assert not any('facebook' in u or 'twitter' in u or 'instagram' in u for u in urls), urls
        assert any(u.endswith('/long') for u in urls) and any('missing-page' in u for u in urls)
        assert by('desktop') >= 8 and by('tablet') == 0 and by('mobile') >= 8, 'device choice'
        assert any(i['state'] == 'Dark mode' and i['device'] == 'desktop' for i in its), 'dark mode capture'
        assert not any('Dark mode' in i['state'] and False for i in its)
        assert any(i['shotType'] == 'interaction' and i['device'] == 'mobile' and i['stateKind'] == 'hamburger' for i in its), 'mobile hamburger'
        assert any(i['stateKind'] == 'cookie' for i in its), 'cookie notice'
        assert any(i['stateKind'] == 'popup' for i in its), 'popup'
        assert all(f in names for i in its for f in i['chunkFiles'])
        assert all(n.endswith('.jpg') for n in names if n.startswith('images/'))
        assert sum(1 for x in pages if x.get('redirectTo')) >= 1 and any(x.get('http') == 404 for x in pages)
        long = [i for i in its if i['url'].endswith('/long') and i['device'] == 'desktop' and i['shotType'] == 'full'][0]; print('long', long['height'], len(long['chunkFiles']))
        assert long['height'] > 8000 and len(long['chunkFiles']) >= 2
        assert not errs, errs
        print('EXTENSION PASSED'); ctx.close()
finally:
    srv.terminate()
