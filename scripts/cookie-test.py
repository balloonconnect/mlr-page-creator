"""Checks the cookie-banner click order: reject -> later/close -> accept (headless Chrome, static HTML)."""
import subprocess, sys, os
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.dirname(__file__) + '/..')
subprocess.run(['npx', 'esbuild', 'src/shared/pagescripts.ts', '--bundle', '--format=iife', '--global-name=PS', '--outfile=/tmp/ps.js', '--log-level=error'], cwd=ROOT, check=True)
BAN = '<div class="cookie-banner" style="position:fixed;bottom:0;left:0;right:0;height:80px;background:#222;color:#fff">We use cookies. %s</div>'
CASES = [
  ('<button>Accept all</button> <button>Reject all</button>', 'reject all', 'reject'),
  ('<button>Accept all</button> <button>I\'ll do this later</button>', "i'll do this later", 'later'),
  ('<button>Accept</button> <a role="button">Remind me later</a>', 'remind me later', 'later'),
  ('<button>Got it</button>', 'got it', 'later'),
  ('<button>Accept cookies</button>', 'accept cookies', 'accept'),
  ('<button>I agree</button>', 'i agree', 'accept'),
  ('<button aria-label="Close">×</button>', '×', 'later'),
]
bad = []
# a normal site popup (not about cookies) must be left alone

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page()
    for html, want, stage in CASES:
        pg.set_content('<body>' + BAN % html + '</body>')
        pg.add_script_tag(path='/tmp/ps.js')
        dry = pg.evaluate('PS.rejectCookies(true)')
        if dry['clicked'] != want or dry['stage'] != stage: bad.append((html, dry))
    pg.set_content('<body><div role="dialog" style="position:fixed;top:10px;left:10px;width:300px;height:200px">Join our newsletter <button>Close</button> <button>Accept</button></div></body>')
    pg.add_script_tag(path='/tmp/ps.js')
    d = pg.evaluate('PS.rejectCookies(true)')
    if d['clicked']: bad.append(('newsletter popup was touched', d))
    b.close()
print('\n'.join(map(str, bad)) or 'COOKIE ORDER OK (%d cases)' % len(CASES))
sys.exit(1 if bad else 0)
