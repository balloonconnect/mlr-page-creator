import type { StateKind } from './website';

/** Page-side scripts shared by the capture helper (Playwright) and the browser extension. Each function must stay self-contained: it is serialised and run inside the page. */
export interface Candidate {
  idx: number;
  kind: StateKind;
  label: string;
  hover: boolean;
  /** n-th candidate with the same kind+label (used to re-find it after a reload) */
  occurrence: number;
}

/** Runs inside the page. Tags safe, reversible UI controls with data-mlr-cand and describes them. */
export function collectCandidates(isMobile: boolean): Omit<Candidate, 'occurrence'>[] {
  const out: Omit<Candidate, 'occurrence'>[] = [];
  document.querySelectorAll('[data-mlr-cand]').forEach((e) => e.removeAttribute('data-mlr-cand'));
  const vis = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 6 && r.height > 6 && cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity || '1') > 0.05 && r.right > 0 && r.left < innerWidth;
  };
  const text = (el: Element) => ((el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '')).replace(/\s+/g, ' ').trim().slice(0, 40);
  const meta = (el: Element) =>
    `${el.id} ${typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${el.getAttribute('data-testid') ?? ''}`.toLowerCase();
  const DENY = /\b(buy|purchase|checkout|pay|order|delete|remove|cancel|submit|send|add to (cart|bag|basket)|confirm|log ?out|sign ?out|unsubscribe|donate|download|apply now)\b/i;
  const navigates = (el: Element) => {
    const href = el.getAttribute('href');
    return el.tagName === 'A' && !!href && !href.startsWith('#') && !/^javascript:/i.test(href);
  };
  const safe = (el: Element, allowNav = false) =>
    vis(el) &&
    !(el as HTMLButtonElement).disabled &&
    el.getAttribute('type') !== 'submit' &&
    !(el.closest('form') && !el.hasAttribute('aria-expanded') && el.tagName !== 'SUMMARY') &&
    !DENY.test(text(el)) &&
    (allowNav || !navigates(el));
  const counts: Record<string, number> = {};
  const seen = new Set<Element>();
  const add = (el: Element, kind: StateKind, label: string, hover: boolean, cap: number) => {
    if (seen.has(el)) return;
    counts[kind] = counts[kind] ?? 0;
    if (counts[kind] >= cap) return;
    counts[kind]++;
    seen.add(el);
    el.setAttribute('data-mlr-cand', String(out.length));
    out.push({ idx: out.length, kind, label, hover });
  };

  // hamburger / menu toggles
  document.querySelectorAll('button,[role=button],a,div,span').forEach((el) => {
    const m = meta(el) + ' ' + (el.textContent ?? '').trim().toLowerCase().slice(0, 12);
    const isToggle = /(hamburger|menu-toggle|menu_toggle|nav-toggle|navbar-toggler|toggle-menu|burger|menu-btn|mobile-menu|\bmenu\b)/.test(m) && (el.hasAttribute('aria-expanded') || el.hasAttribute('aria-controls') || el.tagName === 'BUTTON');
    if (isToggle && el.getAttribute('aria-expanded') !== 'true' && safe(el, true) && (el.getBoundingClientRect().width < 200)) add(el, 'hamburger', isMobile ? 'Mobile hamburger menu open' : 'Menu toggle open', false, 2);
  });
  // dropdown / mega menu: nav items that own a nested panel
  if (!isMobile) {
    document.querySelectorAll('nav li, header li, [role=menubar] > *, [class*=nav] li').forEach((li) => {
      const sub = li.querySelector(':scope > ul, :scope > [role=menu], :scope > [class*=dropdown], :scope > [class*=mega], :scope > [class*=submenu], :scope > div');
      const trigger = (li.querySelector(':scope > a, :scope > button') as Element | null) ?? li;
      if (sub && vis(trigger) && !vis(sub) && !DENY.test(text(trigger))) add(trigger, 'dropdown', `Dropdown open – ${text(trigger) || 'menu'}`, true, 6);
    });
    document.querySelectorAll('[aria-haspopup=true][aria-expanded=false],[aria-haspopup=menu]').forEach((el) => {
      if (vis(el) && !DENY.test(text(el)) && !el.closest('form')) add(el, 'dropdown', `Dropdown open – ${text(el) || 'menu'}`, true, 6);
    });
  } else {
    document.querySelectorAll('nav [aria-expanded=false],[class*=submenu-toggle],[class*=dropdown-toggle]').forEach((el) => {
      if (safe(el, true) && !navigates(el)) add(el, 'dropdown', `Submenu expanded – ${text(el) || 'menu'}`, false, 4);
    });
  }
  // search panel
  document.querySelectorAll('button,[role=button],a').forEach((el) => {
    if (/search/.test(meta(el)) && !el.closest('form') && safe(el, false) && el.getAttribute('aria-expanded') !== 'true') add(el, 'search', 'Search panel open', false, 1);
  });
  // modal / dialog triggers
  document
    .querySelectorAll('[data-bs-toggle=modal],[data-toggle=modal],[data-micromodal-trigger],[data-modal],[data-modal-target],[aria-haspopup=dialog],[data-fancybox],button,[role=button],a[href^="#"]')
    .forEach((el) => {
      const t = text(el);
      const explicit = el.matches('[data-bs-toggle=modal],[data-toggle=modal],[data-micromodal-trigger],[data-modal],[data-modal-target],[aria-haspopup=dialog]');
      const words = /(popup|modal|dialog|subscribe|newsletter|log ?in|sign ?in|register|sign ?up|enquire|enquiry|get a quote|request|book|call ?back|contact us|learn more|watch video|play)/i;
      if ((explicit || words.test(t) || words.test(meta(el))) && safe(el, true) && !el.matches('[data-fancybox]') && !(el.tagName === 'A' && navigates(el) && !explicit)) {
        add(el, 'popup', `Modal open – ${t || 'dialog'}`, false, 4);
      }
    });
  // tabs
  document.querySelectorAll('[role=tab]:not([aria-selected=true]),.nav-tabs .nav-link:not(.active),[class*=tab]:not(.active)>button').forEach((el) => {
    if (safe(el, true) && !navigates(el)) add(el, 'tab', `Tab – ${text(el) || 'tab'}`, false, 6);
  });
  // accordions
  document.querySelectorAll('summary,[aria-expanded=false],.accordion-button.collapsed').forEach((el) => {
    if (el.closest('nav,header') || el.getAttribute('aria-haspopup')) return;
    if (el.tagName === 'SUMMARY' && (el.parentElement as HTMLDetailsElement | null)?.open) return;
    if (safe(el, true) && !navigates(el)) add(el, 'accordion', `Accordion expanded – ${text(el) || 'section'}`, false, 4);
  });
  // carousels / sliders
  document.querySelectorAll('[aria-label*=next i],.swiper-button-next,.slick-next,.carousel-control-next,.owl-next,[class*=next-slide],[class*=slider-next]').forEach((el) => {
    if (safe(el, false)) add(el, 'carousel', 'Carousel – next slide', false, 2);
  });
  // lightbox
  document.querySelectorAll('[data-fancybox],[data-lightbox],a[class*=lightbox],a[class*=zoom]').forEach((el) => {
    if (vis(el)) add(el, 'lightbox', 'Image lightbox open', false, 1);
  });
  // filter / sort panels
  document.querySelectorAll('button,[role=button]').forEach((el) => {
    if (/\b(filter|sort)\b/i.test(text(el)) && safe(el, false)) add(el, 'filter', `Filter panel open – ${text(el)}`, false, 2);
  });
  // forms: validation state (focus/blur required fields – never submit)
  const forms = Array.from(document.forms).filter((f) => vis(f) && f.querySelector('[required],[aria-required=true]'));
  forms.slice(0, 2).forEach((f, i) => {
    f.setAttribute('data-mlr-cand', String(out.length));
    out.push({ idx: out.length, kind: 'form', label: `Form validation state${forms.length > 1 ? ' ' + (i + 1) : ''}`, hover: false });
  });
  return out;
}

/** Visible overlays that appear on their own (cookie banners, announcement / newsletter popups). */
export function detectOverlays(): { kind: 'cookie' | 'popup'; label: string }[] {
  const res: { kind: 'cookie' | 'popup'; label: string }[] = [];
  const area = innerWidth * innerHeight;
  const nodes = document.querySelectorAll('[role=dialog],[aria-modal=true],[class*=modal],[class*=popup],[class*=overlay],[class*=cookie],[id*=cookie],[class*=consent],[id*=consent],[class*=newsletter],[class*=banner]');
  const seen = new Set<string>();
  nodes.forEach((el) => {
    const cs = getComputedStyle(el);
    const r = (el as HTMLElement).getBoundingClientRect();
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) return;
    if (!(cs.position === 'fixed' || cs.position === 'sticky' || cs.position === 'absolute')) return;
    const vis = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    if (vis < area * 0.04) return;
    const m = `${el.id} ${(el as HTMLElement).className}`.toLowerCase();
    const kind = /cookie|consent|gdpr/.test(m) ? 'cookie' : 'popup';
    const key = kind;
    if (seen.has(key)) return;
    seen.add(key);
    res.push({ kind, label: kind === 'cookie' ? 'Cookie consent banner' : 'Popup shown on load' });
  });
  return res;
}

export function domSignature(): string {
  let n = 0;
  let area = 0;
  document.querySelectorAll('body *').forEach((el) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      n++;
      area += Math.round(r.width * r.height) % 9973;
    }
  });
  return `${n}|${area}|${document.documentElement.scrollHeight}|${document.querySelectorAll('[aria-expanded=true]').length}|${document.querySelectorAll('[open],.show,.active,.open').length}`;
}

export function withOccurrence(list: Omit<Candidate, 'occurrence'>[]): Candidate[] {
  const seen = new Map<string, number>();
  return list.map((c) => {
    const k = c.kind + '|' + c.label;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return { ...c, occurrence: n };
  });
}


/**
 * Cookie banner: find a control inside the consent dialog and click it, in this order of preference:
 * Reject all / Decline / Only necessary -> Save choices -> "Later" / Close / Got it -> Cookie settings -> Accept all (last resort).
 * dryRun = true only reports what it would click. Self-contained (runs inside the page).
 */
export function rejectCookies(dryRun: boolean): { clicked: string; stage: string } {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.bottom > 0 && r.top < innerHeight * 1.2;
  };
  const BOX = '[class*=cookie i],[id*=cookie i],[class*=consent i],[id*=consent i],[id*=onetrust i],[class*=onetrust i],[class*=cmp i],[id*=cmp i],[class*=gdpr i],[id*=gdpr i],[class*=privacy i],[id*=privacy i],[class*=truste i],[id*=truste i],[id*=cookiebot i],[class*=didomi i],[id*=didomi i],[role=dialog],[aria-modal=true]';
  const REJECT = /^(reject|decline|deny|refuse|disagree|no,? thanks|no thank you|do not accept|i do not accept|opt out|continue without accepting|only (necessary|essential|required)|(use |accept )?(only )?(necessary|essential|required|strictly necessary)( cookies)?( only)?$|accept (only )?(necessary|essential|required))/;
  const SETTINGS = /^(manage|customi[sz]e|cookie settings|cookies settings|preferences|settings|more options|manage preferences|manage cookies|cookie preferences|show purposes)/;
  const SAVE = /^(confirm( my)? (choices|selection|settings)|save( my)? (settings|preferences|choices|selection)|save and close|save & close|allow selection|confirm)$/;
  const LATER = /^(remind me later|ask me later|maybe later|not now|later|i'?ll do this later|i will do this later|do this later|decide later|skip|skip for now|dismiss|close|got it|understood|no,? thanks?|×|x|✕|✖)$/;
  const ACCEPT = /^(accept( all)?( cookies)?|allow( all)?( cookies)?|agree|i agree|i accept|ok|okay|yes,? i agree|accept and close|accept & close|accept & continue|accept and continue|continue|consent)$/;
  const controls = Array.from(document.querySelectorAll<HTMLElement>('button,a,[role=button],input[type=button],input[type=submit]')).filter((el) => visible(el) && !!el.closest(BOX));
  const label = (el: HTMLElement) => norm((el.innerText || (el as HTMLInputElement).value || el.getAttribute('aria-label') || el.getAttribute('title') || '').slice(0, 80));
  // Later / Close / Accept only count inside a banner that is really about cookies, so ordinary site popups are never dismissed here.
  const consentBox = (el: HTMLElement) => { const b = el.closest(BOX); return !!b && /cookie|consent|gdpr|tracking|data protection|privacy preferences/i.test((b.textContent || '').slice(0, 1500)); };
  for (const [re, stage] of [[REJECT, 'reject'], [SAVE, 'save'], [LATER, 'later'], [SETTINGS, 'settings'], [ACCEPT, 'accept']] as [RegExp, string][]) {
    const hit = controls.find((el) => { const l = label(el); return !!l && re.test(l) && (stage !== 'later' && stage !== 'accept' || consentBox(el)); });
    if (hit) { if (!dryRun) hit.click(); return { clicked: label(hit), stage }; }
  }
  return { clicked: '', stage: '' };
}
