import http from 'node:http';

/** A small website that exercises everything the scanner has to handle. */
const STRIPES = ['#e63946', '#2a9d8f', '#264de4', '#e9c46a', '#8e44ad', '#16a085', '#d35400', '#34495e'];

const layout = (title: string, body: string, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}body.dark{background:#111;color:#eee}body.dark header{background:#181818;border-color:#333}body.dark .hero{background:#1d2b44}body{margin:0;font:16px system-ui,sans-serif;color:#222}
header{position:sticky;top:0;background:#fff;border-bottom:1px solid #ddd;z-index:10;display:flex;align-items:center;gap:20px;padding:12px 24px}
header .logo{font-weight:700}
nav ul{list-style:none;margin:0;padding:0;display:flex;gap:18px}
nav li{position:relative}
nav li>ul.dropdown{display:none;position:absolute;top:100%;left:0;background:#fff;border:1px solid #ccc;padding:10px;min-width:180px;flex-direction:column;gap:6px}
nav li:hover>ul.dropdown,nav li:focus-within>ul.dropdown{display:flex}
button{font:inherit;padding:6px 12px;cursor:pointer}
.hamburger{display:none}
.search-btn{margin-left:auto}
.search-panel{display:none;padding:14px 24px;background:#f4f4f4}.search-panel.open{display:block}
.hero{height:420px;background:#cfe3ff;display:flex;align-items:center;justify-content:center;font-size:32px}
section{padding:32px 24px}
.tabs button[aria-selected=true]{background:#264de4;color:#fff}
.panel{display:none;padding:12px;border:1px solid #ddd}.panel.on{display:block}
.acc-body{display:none;padding:8px 0}.acc-body.open{display:block}
.carousel{display:flex;gap:8px;align-items:center}.slide{width:300px;height:120px;background:#2a9d8f;color:#fff;display:flex;align-items:center;justify-content:center}.slide.s2{background:#e63946}
.modal{display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:50;align-items:center;justify-content:center}.modal.show{display:flex}
.modal .box{background:#fff;padding:28px;min-width:260px;max-width:90vw}
.cookie{position:fixed;left:0;right:0;bottom:0;background:#111;color:#fff;padding:18px 24px;z-index:40}
footer{background:#222;color:#eee;padding:24px}footer a{color:#9cf;margin-right:14px}
.stripe{height:1000px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:28px}
@media(max-width:768px){nav.main{display:none}nav.main.open{display:block;position:absolute;top:56px;left:0;right:0;background:#fff;border-bottom:1px solid #ccc;padding:12px}nav.main.open ul{flex-direction:column}.hamburger{display:block;margin-left:auto}.search-btn{margin-left:0}}
</style></head><body>
<header><span class="logo">Acme</span>
<button class="hamburger" aria-label="Open menu" aria-expanded="false" aria-controls="mainnav" id="burger">☰</button>
<nav class="main" id="mainnav" aria-label="Main"><ul>
<li><a href="/">Home</a></li><li><a href="/about">About</a></li>
<li><a href="/services">Services</a><ul class="dropdown"><li><a href="/services/web">Web design</a></li><li><a href="/services/seo">SEO</a></li></ul></li>
<li><a href="/blog">Blog</a></li><li><a href="/contact">Contact</a></li></ul></nav>
<button aria-label="Toggle dark mode" id="themebtn">Dark mode</button><button class="search-btn" aria-label="Search" id="searchbtn">Search</button></header>
<div class="search-panel" id="searchpanel"><input placeholder="Search site"> </div>
${body}
<footer><a href="/privacy">Privacy</a><a href="/sitemap.html">Sitemap</a><a href="https://facebook.com/acme">Facebook</a><a href="https://instagram.com/acme">Instagram</a><a href="/files/brochure.pdf">Brochure (PDF)</a><a href="/private/area">Private</a></footer>
<script>
document.getElementById('burger').onclick=function(){var n=document.getElementById('mainnav');var o=n.classList.toggle('open');this.setAttribute('aria-expanded',o)};
if(localStorage.getItem('theme')==='dark')document.body.classList.add('dark');document.getElementById('themebtn').onclick=function(){var d=document.body.classList.toggle('dark');localStorage.setItem('theme',d?'dark':'light')};
document.getElementById('searchbtn').onclick=function(){document.getElementById('searchpanel').classList.toggle('open')};
${extra}
</script></body></html>`;

const home = () =>
  layout(
    'Acme – Home',
    `<div class="hero">Welcome to Acme</div>
<section><h2>What we do</h2><p>Services, design and more. <a href="/services">See services</a>.</p>
<button id="subscribe" data-modal-target="newsletter">Subscribe to newsletter</button>
<div class="modal" id="newsletter" role="dialog" aria-modal="true"><div class="box"><h3>Join our newsletter</h3><p>Get updates.</p><button id="closem">Close</button></div></div></section>
<section class="tabs"><div role="tablist"><button role="tab" aria-selected="true" data-p="p1">Overview</button> <button role="tab" aria-selected="false" data-p="p2">Pricing</button></div>
<div class="panel on" id="p1">Overview panel</div><div class="panel" id="p2" style="height:700px;background:#fff7e0">Pricing panel (taller)</div></section>
<section><h2>FAQ</h2><button class="accbtn" aria-expanded="false">What is Acme?</button><div class="acc-body" style="height:260px;background:#eef">Acme is an example company.</div></section>
<section><div class="carousel"><button aria-label="Next slide" id="nextslide">Next ›</button><div class="slide" id="slide">Slide 1</div></div></section>
<section><form action="/contact" method="post"><label>Email <input type="email" name="email" required></label> <button type="submit">Send</button></form></section>
<section><img loading="lazy" alt="lazy" width="600" height="300" style="background:#9b59b6" src="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='600' height='300'><rect width='600' height='300' fill='%239b59b6'/></svg>"></section>
<div class="cookie" id="cookie">We use cookies. <button id="okc">Accept all</button> <button id="rej">Reject all</button></div>`,
    `document.querySelectorAll('[role=tab]').forEach(function(t){t.onclick=function(){document.querySelectorAll('[role=tab]').forEach(function(x){x.setAttribute('aria-selected','false')});t.setAttribute('aria-selected','true');document.querySelectorAll('.panel').forEach(function(p){p.classList.remove('on')});document.getElementById(t.dataset.p).classList.add('on')}});
document.querySelector('.accbtn').onclick=function(){var b=document.querySelector('.acc-body');var o=b.classList.toggle('open');this.setAttribute('aria-expanded',o)};
document.getElementById('nextslide').onclick=function(){var s=document.getElementById('slide');s.textContent='Slide 2';s.classList.add('s2')};
document.getElementById('subscribe').onclick=function(){document.getElementById('newsletter').classList.add('show')};
document.getElementById('closem').onclick=function(){document.getElementById('newsletter').classList.remove('show')};
document.getElementById("okc").onclick=function(){document.getElementById("cookie").style.display="none"};document.getElementById("rej").onclick=function(){document.getElementById("cookie").style.display="none";window.__rejected=1;document.cookie="rej=1;path=/"};`,
  );

const simple = (title: string, extraBody = '') => layout(`Acme – ${title}`, `<section><h1>${title}</h1><p>Content of ${title}.</p>${extraBody}</section>`);

const longPage = () => layout('Acme – Long page', STRIPES.map((c, i) => `<div class="stripe" style="background:${c}">Stripe ${i + 1}</div>`).join('') + STRIPES.map((c, i) => `<div class="stripe" style="background:${c}">Stripe ${i + 9}</div>`).join(''));

export interface Fixture {
  url: string;
  port: number;
  hits: Map<string, number>;
  close: () => Promise<void>;
}

export async function startFixture(o: { sitemap?: boolean } = {}): Promise<Fixture> {
  const withMap = o.sitemap !== false;
  const hits = new Map<string, number>();
  let base = '';
  const pages: Record<string, () => string> = {
    '/': home,
    '/about': () => simple('About us', '<p><a href="/about/our-story">Our story</a> <a href="/about/leadership">Leadership</a> <a href="/missing-page">Old brochure page</a> <a href="/old-team">Team</a> <a href="https://example.org/report.pdf">Annual report</a> <a href="/media/intro.mp4">Intro video</a></p>'),
    '/about/our-story': () => simple('Our story'),
    '/about/leadership': () => simple('Leadership'),
    '/services': () => simple('Services', '<ul><li><a href="/services/web">Web design</a></li><li><a href="/services/seo">SEO</a></li></ul>'),
    '/services/web': () => simple('Web design'),
    '/services/seo': () => simple('SEO'),
    '/contact': () => simple('Contact', '<form method="post" action="/contact"><input required name="n"><button type="submit">Send message</button></form>'),
    '/privacy': () => simple('Privacy policy'),
    '/blog': () => simple('Blog', '<a href="/blog/post-1">Post 1</a> <a class="next" href="/blog?page=2" rel="next">Next page</a>'),
    '/blog/post-1': () => simple('Post 1'),
    '/sitemap.html': () => simple('Sitemap', '<a href="/about">About</a>'),
    '/long': longPage,
    '/hidden-landing': () => simple('Hidden landing'), // only in sitemap.xml
    '/private/area': () => simple('Private area'),
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', base || 'http://x');
    const p = u.pathname.replace(/\/$/, '') || '/';
    hits.set(p, (hits.get(p) ?? 0) + 1);
    if (req.method === 'POST') {
      res.writeHead(500);
      return res.end('forms must never be submitted');
    }
    if (p === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(`User-agent: *\nDisallow: /private\n${withMap ? `Sitemap: ${base}/sitemap.xml\n` : ''}`);
    }
    if (p === '/sitemap.xml' && withMap) {
      res.writeHead(200, { 'content-type': 'application/xml' });
      return res.end(`<?xml version="1.0"?><urlset>${['/', '/about', '/hidden-landing', '/long', '/private/area'].map((x) => `<url><loc>${base}${x}</loc></url>`).join('')}</urlset>`);
    }
    if (p === '/old-team') {
      res.writeHead(302, { location: '/about/leadership' });
      return res.end();
    }
    if (p === '/files/brochure.pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      return res.end('%PDF-1.4');
    }
    if (p === '/blog' && u.searchParams.get('page') === '2') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(simple('Blog page 2'));
    }
    const page = pages[p];
    if (page) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(page());
    }
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(layout('Not found', `<section><h1>Oops – page not found</h1><p>Custom 404 page.</p></section>`));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  base = `http://127.0.0.1:${port}`;
  return { url: base, port, hits, close: () => new Promise<void>((r) => server.close(() => r())) };
}
