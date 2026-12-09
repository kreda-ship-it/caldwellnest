// ============================================================
// KEEP NESTREL CLOSE — installing Nestrel as an app, sharing it, and a gentle reminder (2026-10-12)
//
//  - pwaInit()           registers the service worker (sw.js), catches the browser's install offer,
//                        and, a few seconds after a signed-in visit starts, considers the reminder.
//                        Called once from boot.js.
//  - pwaShowKeepClose()  the "Keep Nestrel Close" screen, shown ONCE, right after a first signup
//                        (finishSetup in auth.js). Explains Add to Home Screen for the student's own
//                        device, offers the real install button where the browser has one, and
//                        Explore / Share / Maybe later. Never in the way: closing it is always one tap.
//  - pwaShare()          Share Nestrel: the phone's own share sheet where there is one, otherwise
//                        copying https://nestrel.org. Shares the public front page only.
//  - the reminder        a small card for students who have been back on 3 different days and still
//                        use Nestrel in a browser tab. Dismissed once: quiet for 30 days. Twice: never.
//
// What is remembered, and where: Nestrel has no saved-preferences table, so these choices live in
// this browser (localStorage), one key per account: nestrel_pwa_<user id> = { onboard, days, last,
// dismissed, dismissedAt }. Only on/off flags and dates — nothing personal. On another device the
// student simply starts fresh, which is right: installing is per device anyway.
// Not done here: notifications — they live in js/push.js (2026-10-12). Not done at all, on purpose:
// streaks, forced redirects.
// ============================================================

const PWA_URL = 'https://nestrel.org';
let _pwaPrompt = null;          // the browser's install offer (Chrome/Edge/Android), kept until used

function pwaInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}
// Which instructions fit this device. iPadOS reports itself as a Mac, so touch decides.
function pwaPlatform() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (ios) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'desktop';
}
function pwaKey(id) { return 'nestrel_pwa_' + id; }
function pwaLoad(id) { try { return JSON.parse(localStorage.getItem(pwaKey(id))) || {}; } catch { return {}; } }
function pwaSave(id, st) { try { localStorage.setItem(pwaKey(id), JSON.stringify(st)); } catch { /* private mode: just don't remember */ } }

function pwaInit() {
  // Only on a real site (https, or localhost while testing). A file:// page cannot have a worker.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('/sw.js').catch(err => console.warn('[pwa] service worker', err.message));
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();                 // keep the offer for our own button instead of the browser's mini-bar
    _pwaPrompt = e;
    document.querySelectorAll('[data-pwa-install]').forEach(b => { b.hidden = false; });
  });
  window.addEventListener('appinstalled', () => {
    _pwaPrompt = null;
    const u = getEffectiveUser();
    if (u) pwaSave(u.id, { ...pwaLoad(u.id), installed: true });
    pwaHideReminder();
    pwaGetAppSync();
  });
  pwaGetAppSync();                      // inside the installed app, every "Get the app" button hides
  setTimeout(pwaMaybeRemind, 6000);
}

// ---- The "Keep Nestrel Close" screen ----
function pwaStepsHTML() {
  const p = pwaPlatform();
  // The iOS share symbol (a box with an arrow out of it), drawn here: the app's icon set has none.
  const share = '<svg class="kc-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';
  if (p === 'ios') return `
    <ol class="kc-steps">
      <li>Tap <b>Share</b> ${share} at the bottom of Safari (in Chrome, it's at the top).</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
      <li>Tap <b>Add</b>. Nestrel opens from your home screen like an app.</li>
    </ol>`;
  if (p === 'android') return `
    <ol class="kc-steps">
      <li>Tap the <b>⋮ menu</b> at the top right of Chrome.</li>
      <li>Tap <b>Install app</b> or <b>Add to Home screen</b>.</li>
      <li>Nestrel opens from your home screen like an app.</li>
    </ol>`;
  return `
    <ol class="kc-steps">
      <li>In Chrome or Edge, click the <b>install</b> icon at the right of the address bar.</li>
      <li>Or bookmark Nestrel: press <b>${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} + D</b>.</li>
    </ol>`;
}

function pwaShowKeepClose() {
  const u = getEffectiveUser();
  if (!u || pwaInstalled()) return;
  const st = pwaLoad(u.id);
  if (st.onboard) return;               // seen once already: never again
  pwaSave(u.id, { ...st, onboard: 'shown' });
  pwaHideReminder();
  document.getElementById('kcSteps').innerHTML = pwaStepsHTML();
  document.querySelectorAll('[data-pwa-install]').forEach(b => { b.hidden = !_pwaPrompt; });
  openModal('keepCloseModal');
}

function pwaCloseKeepClose(how) {
  const u = getEffectiveUser();
  if (u) pwaSave(u.id, { ...pwaLoad(u.id), onboard: how });
  closeModal('keepCloseModal');
}

async function pwaInstall() {
  if (!_pwaPrompt) return;
  _pwaPrompt.prompt();
  const { outcome } = await _pwaPrompt.userChoice;
  _pwaPrompt = null;
  document.querySelectorAll('[data-pwa-install]').forEach(b => { b.hidden = true; });
  if (outcome === 'accepted') { pwaCloseKeepClose('installed'); pwaHideReminder(); toast('Nestrel is on your home screen'); }
}

// ---- Sharing ----
async function pwaShare() {
  const data = { title: 'Nestrel', text: 'Caldwell\'s student marketplace, events and clubs, all in one place.', url: PWA_URL };
  if (navigator.share) {
    try { await navigator.share(data); return; }
    catch (e) { if (e.name === 'AbortError') return; }   // they closed the sheet: nothing to do
  }
  try { await navigator.clipboard.writeText(PWA_URL); toast('Link copied: nestrel.org'); }
  catch { window.prompt('Copy this link to share Nestrel:', PWA_URL); }
}

// ---- The return reminder ----
// Counts the days a student opens Nestrel in a browser tab; from the third, offers to install once.
function pwaMaybeRemind() {
  const u = getEffectiveUser();
  if (!u || currentRole !== 'student' || (typeof adminPreviewMode !== 'undefined' && adminPreviewMode)) return;
  if (pwaInstalled()) return;
  const st = pwaLoad(u.id);
  const today = new Date().toISOString().slice(0, 10);
  if (st.last !== today) { st.days = (st.days || 0) + 1; st.last = today; pwaSave(u.id, st); }
  if (st.installed || (st.dismissed || 0) >= 2 || (st.days || 0) < 3) return;
  if (st.dismissedAt && Date.now() - st.dismissedAt < 30 * 864e5) return;
  if (document.getElementById('keepCloseModal')?.classList.contains('open')) return;
  const el = document.getElementById('pwaReminder');
  if (!el) return;
  document.getElementById('pwaRemindText').textContent = pwaPlatform() === 'desktop'
    ? 'Install Nestrel or bookmark it, so it\'s one click away.'
    : 'Add Nestrel to your home screen, so it\'s one tap away.';
  el.hidden = false;
}
function pwaHideReminder() { const el = document.getElementById('pwaReminder'); if (el) el.hidden = true; }
function pwaDismissReminder() {
  const u = getEffectiveUser();
  if (u) { const st = pwaLoad(u.id); pwaSave(u.id, { ...st, dismissed: (st.dismissed || 0) + 1, dismissedAt: Date.now() }); }
  pwaHideReminder();
}
// "Show me how" on the reminder: the full screen again, whatever it said before.
function pwaReminderHow() {
  pwaHideReminder();
  document.getElementById('kcSteps').innerHTML = pwaStepsHTML();
  document.querySelectorAll('[data-pwa-install]').forEach(b => { b.hidden = !_pwaPrompt; });
  openModal('keepCloseModal');
}

// ---- "Get the app" (2026-12-08) ----
// One button, in three places (Kal: "all of them"): the front page under Join, a slim card on Home
// (phones only), and a row on the Profile page. Each carries data-pwa-get, so pwaGetAppSync() can
// hide all of them inside the installed app, where they mean nothing.
//
// What a tap does depends on what the phone allows — Apple lets no website install itself:
//  - Android / desktop Chrome or Edge, when the browser has offered an install (_pwaPrompt): the
//    phone's own one-tap install, straight away. No guide in between.
//  - iPhone, and any browser without that offer: a short picture guide (#getAppModal), with a
//    bouncing arrow pointing at where the button they need actually is.
//  - Inside Instagram, Snapchat, TikTok, GroupMe… (in-app browsers): none of them can install
//    anything, so the guide starts with "open this in Safari/Chrome" and a Copy link button.
function pwaInAppBrowser() {
  return /Instagram|FBAN|FBAV|FB_IAB|Snapchat|GroupMe|TikTok|musical_ly|LinkedInApp|Line\//i.test(navigator.userAgent);
}

function pwaGetAppSync() {
  const installed = pwaInstalled();
  document.querySelectorAll('[data-pwa-get]').forEach(el => { el.hidden = installed; });
}

async function pwaGetApp() {
  if (pwaInstalled()) { toast('You\'re already in the Nestrel app'); return; }
  if (_pwaPrompt && !pwaInAppBrowser()) { await pwaInstall(); return; }
  const g = pwaGuide();
  document.getElementById('gaSteps').innerHTML = g.html;
  const modal = document.getElementById('getAppModal');
  // The arrow points where the button is: down at Safari's bottom bar, up at a top-right menu.
  modal.classList.remove('is-arrow-down', 'is-arrow-up');
  if (g.arrow) modal.classList.add('is-arrow-' + g.arrow);
  openModal('getAppModal');
}

async function pwaCopyLink() {
  try { await navigator.clipboard.writeText(PWA_URL); toast('Link copied — paste it into Safari or Chrome'); }
  catch { window.prompt('Copy this link, then open it in Safari or Chrome:', PWA_URL); }
}

// The guide's steps for this device, each with a small picture of the thing to tap.
// Returns { html, arrow } — arrow is 'down', 'up' or null.
function pwaGuide() {
  const p = pwaPlatform();
  const ua = navigator.userAgent;
  const shareIco = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';
  const addIco = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8"/><path d="M8 12h8"/></svg>';
  const step = (n, title, sub, pic) => `
    <li class="ga-step">
      <span class="ga-num">${n}</span>
      <span class="ga-text"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</span>
      <span class="ga-pic" aria-hidden="true">${pic}</span>
    </li>`;
  const list = items => `<ol class="ga-steps">${items.join('')}</ol>`;

  if (pwaInAppBrowser()) {
    const browser = p === 'ios' ? 'Safari' : 'Chrome';
    return { arrow: null, html: `
      <p class="ga-note">This app's browser can't add Nestrel to your home screen. Open it in ${browser} first:</p>
      ${list([
        step(1, 'Tap ••• or the ↗ button', `Usually at the top right. Choose <b>Open in ${browser}</b> (or "Open in browser").`, '<span class="ga-pill">•••</span>'),
        step(2, `Or copy the link and paste it into ${browser}`, '', `<button class="ga-copy" onclick="pwaCopyLink()">Copy link</button>`),
        step(3, 'Then tap Get the app again', 'The steps for your phone will show there.', addIco),
      ])}` };
  }
  if (p === 'ios') {
    const chrome = /CriOS/.test(ua);
    return { arrow: chrome ? 'up' : 'down', html: list([
      step(1, 'Tap the Share button', chrome ? 'At the top right of Chrome.' : 'In Safari\'s bottom bar. If you see <b>•••</b> instead, tap that first, then <b>Share</b>.', `<span class="ga-pill">${shareIco}</span>`),
      step(2, 'Tap Add to Home Screen', 'Scroll down the list, or tap <b>View More</b>, to find it.', `<span class="ga-row">${addIco}Add to Home Screen</span>`),
      step(3, 'Tap Add', 'Nestrel appears on your home screen. Open it from there.', '<span class="ga-pill is-blue">Add</span>'),
    ]) };
  }
  if (p === 'android') {
    return { arrow: 'up', html: list([
      step(1, 'Tap the ⋮ menu', 'At the top right of Chrome.', '<span class="ga-pill">⋮</span>'),
      step(2, 'Tap Install app', 'It may say <b>Add to Home screen</b> instead.', `<span class="ga-row">${addIco}Install app</span>`),
      step(3, 'Tap Install', 'Nestrel appears on your home screen. Open it from there.', '<span class="ga-pill is-blue">Install</span>'),
    ]) };
  }
  return { arrow: null, html: list([
    step(1, 'In Chrome or Edge, click the install icon', 'At the right end of the address bar.', addIco),
    step(2, `Or bookmark Nestrel: ${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} + D`, 'So it is one click away.', '<span class="ga-pill">★</span>'),
  ]) };
}
