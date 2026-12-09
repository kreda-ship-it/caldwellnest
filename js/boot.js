// ============================================================
// BOOT
// Starts the app. MUST load last — it is the only file that runs code instead of just defining it.
// Split out of index.html on 2026-07-11. Loaded as a plain script (not a
// module) so every function stays global — the HTML's onclick="..." handlers
// depend on that. Load order is set in index.html; boot.js must stay last.
// ============================================================

currentRole = 'student';
masonryInit(); // desktop listing grids pack like Pinterest — see js/listings.js
fbInitFab();   // the small round Feedback button: its saved place, and dragging it — see js/feedback.js
pwaInit();     // installable app: the service worker, the install offer, the return reminder — see js/pwa.js
pushInit();    // push notifications: taps on alerts, sign-out, the offer card — see js/push.js
const _settingsReady = loadPlatformSettings();
// Wait for Supabase to finish restoring the saved login BEFORE the first data load.
// initStudent() used to fire immediately and race the session restore: when its
// queries went out before the auth token was ready, RLS answered as if we were an
// anonymous visitor and returned a partial/empty feed — listings then "randomly"
// appeared or vanished depending on which request won the race on each reload.
const _sessionReady = supabaseClient.auth.getSession();
// Read once, now, before anything else touches the URL: is this page load the student coming
// back from "Continue with Google"? Holds 'signup', 'login' or null. See signInWithGoogle() in auth.js.
const _fromGoogle = takeGoogleReturnFlag();
_sessionReady.then(() => initStudent());

// Password-recovery return. Two detectors on purpose, both idempotent:
//  - the hash, if supabase-js has not yet stripped it (it removes it once it consumes the token)
//  - the PASSWORD_RECOVERY event, which fires whether or not we won that race
// Registered here rather than later because the event fires as soon as the client finishes
// parsing the URL. Without this, the recovery session looks like a normal login and STATE A
// below sends them to the feed with their password still unchanged.
if (/[#&]type=recovery/.test(window.location.hash)) showResetScreen();
supabaseClient.auth.onAuthStateChange((event) => {
  if (event === 'PASSWORD_RECOVERY') showResetScreen();
});

// Early restore: paint the last-visited page immediately (no network wait) so a
// browser-forced reload shows the right page instead of flashing the landing page.
//
// cn_last_page lives in sessionStorage, which dies with the TAB — so reloading a live tab
// keeps it, but closing the app and reopening it does not. That is the common case, and it
// used to land a perfectly signed-in student on the "Join us" pitch. We cannot know yet
// whether the session is still valid (getSession() is async and may hit the network to
// refresh), but we DO know synchronously whether this device has signed in before. If it
// has, painting the feed is right far more often than painting the landing page; the async
// block below corrects to the welcome-back login on the rare miss.
if (!adminPreviewMode && !_recoveryMode) {
  // Before any page paints, so the first render is already the right one. Restoring after
  // would show the default feed and then swap it, which reads as a glitch rather than as a
  // restore.
  restoreListingFilters();
  const _rp = sessionStorage.getItem('cn_last_page');
  if (_rp && _rp !== 'home' && document.getElementById('page-' + _rp)) showPage(_rp);
  else if (getPriorUser()) showPage('feed');
}

// Where a page load goes once the saved login is known. Named (it used to be an unnamed function run
// on the spot) so the lines after it can catch anything that goes wrong inside and always take the
// "Signing you in…" screen down again (2026-12-08; see signinWaitShow in js/auth.js).
async function bootRestore() {
  if (adminPreviewMode) return;
  // Mid-reset: the session is real but the student has not set their password yet.
  if (_recoveryMode) return;
  const [, { data: { session } }] = await Promise.all([_settingsReady, _sessionReady]);
  if (!session) {
    // Back from Google without a session: Google or the .edu gate refused. Say why.
    if (_fromGoogle && showGoogleReturnError(_fromGoogle)) return;
    if (applyMaintenance()) return;
    // A deep link with no session is the walk-up-and-scan case, and it is the one most likely
    // to be got wrong: dropping the intent here means the student logs in and lands on the
    // home feed with no idea what happened to the poster they scanned. evHandleColdRoute()
    // stores the route BEFORE showing the login, and enterStudentSession() picks it back up.
    //
    // An unresolved session and an absent session must not render the same way — this branch
    // only runs once _sessionReady has resolved, so by here "no session" is a fact rather
    // than a race.
    if (evHandleColdRoute(false) || fbHandleColdRoute(false) || pushHandleColdRoute(false)) return;
    const lastPage = sessionStorage.getItem('cn_last_page');
    const onPrivatePage = ['messages', 'profile', 'orgs'].includes(lastPage); // the early restore may have painted a signed-in-only page
    const prior = getPriorUser();
    if (prior) {
      // STATE B — this device knows someone, but the session is gone or expired.
      // Feed behind, welcome-back login in front. Never the "Join us" pitch: they joined.
      if (onPrivatePage || !lastPage) showPage('feed');
      openModal('loginModal');
    } else if (onPrivatePage) {
      // STATE C — nobody known here, and we're sitting on a page that needs an account.
      showPage('home');
    }
    // STATE C otherwise: leave the landing page exactly as it is (or the feed, if a
    // signed-out visitor was browsing it — that has always been allowed).
    return;
  }

  // Check if this is an admin account
  const { data: roles } = await supabaseClient.from('user_roles').select('role_id, school').eq('user_id', session.user.id);
  if (roles && roles.length > 0) {
    // Admin session — restore admin panel directly
    aAdminSchool = roles[0].school || null;
    if (aAdminSchool) {
      const { data: sc } = await supabaseClient.from('schools').select('brand_name').eq('slug', aAdminSchool).maybeSingle();
      aAdminBrand = sc?.brand_name || aAdminSchool;
      _schoolBrandCache[aAdminSchool] = aAdminBrand;
    }
    document.getElementById('studentApp').style.display = 'none';
    document.getElementById('adminApp').style.display = 'block';
    currentRole = 'admin';
    adminUUID = session.user.id;
    initAdmin();
    return;
  }

  // Student session — restore normally
  // Retried, not read once: a single failed read used to stop here silently and leave the student
  // looking at a stuck screen until they refreshed (fetchOwnProfile in js/auth.js).
  const profile = await fetchOwnProfile(session.user.id);
  if (!profile) { signinWaitTrouble(); return; }

  if (profile.status === 'suspended') {
    const { data: sh } = await supabaseClient.from('suspension_history').select('id').eq('profile_id', profile.id).eq('action', 'suspended').order('created_at', { ascending: false }).limit(1).maybeSingle();
    await supabaseClient.auth.signOut();
    showSuspensionScreen(profile.email || session.user.email, profile.id, profile.suspension_reason, sh?.id || null);
    return;
  }

  // First return from "Continue with Google": the account exists but has no username,
  // password or consent yet. The finish screen collects them and then enters the app itself.
  if (needsGoogleFinish(session.user, profile)) { showGoogleFinishScreen(session.user, profile); return; }

  sUser = { id: session.user.id, first: profile.first_name, last: profile.last_name, name: profile.first_name + ' ' + profile.last_name, display_name: profile.display_name || null, email: profile.email || session.user.email, username: profile.username || null, bio: profile.bio || null, pronouns: profile.pronouns || null, major: profile.major, year: profile.year, initials: profile.initials, color: profile.color, avatar_url: profile.avatar_url || null, created_at: profile.created_at || null, school: profile.school || 'caldwell' };
  if (applyMaintenance()) return;
  updateSNav();
  loadFavorites(true);   // stars need the set; see enterStudentSession() for why it is early
  rememberUser(profile, session.user.email); // keep the hint fresh
  // STATE A — valid session. Invisible reload: return to the page the student was on before
  // the browser reloaded the tab, and otherwise go straight to the feed. That `else` is the
  // fix: without it, a signed-in student with no cn_last_page (i.e. anyone reopening the app
  // rather than reloading a live tab) simply stayed on the "Join us" landing page.
  const lastPage = sessionStorage.getItem('cn_last_page');
  // The console cannot be restored with a bare showPage(): its markup is an empty shell until
  // orgConsoleOpen() has chosen an organization and rendered into it. It gets its own restore,
  // which re-reads the remembered org and checks the officer still holds it.
  // A deep link beats the remembered page. Someone who just scanned a poster is asking for
  // one specific thing, and restoring wherever they happened to be last would ignore it.
  // evHandleColdRoute() returns true when it has taken the screen, so nothing paints twice.
  if (evHandleColdRoute(true) || fbHandleColdRoute(true) || pushHandleColdRoute(true)) {
    /* the event modal, the Feedback page (#/feedback), or what a tapped alert points at
       (#/chat/…, #/listing/…), has the screen */
  } else if (lastPage === 'org-console') {
    orgConsoleRestore();
  } else if (lastPage && lastPage !== 'home' && document.getElementById('page-' + lastPage)) {
    showPage(lastPage);
    // Same shape as the console one line above: #orgDirList is an empty div until
    // renderOrgDirectory() fills it, so a bare showPage() restores a blank page that looks
    // like a directory with nothing in it.
    if (lastPage === 'orgs') renderOrgDirectory();
    // page-org renders one SPECIFIC organization, so the page name alone is not enough — the
    // id is stored alongside it. With the id we return to the org the student was reading;
    // without it (a tab that never opened one, or storage that refused) the directory is the
    // honest fallback, because it is where that page is reached from.
    if (lastPage === 'org') {
      const backTo = loadUiState('orgPage');
      if (backTo) orgPageOpen(backTo);
      else { showPage('orgs'); renderOrgDirectory(); }
    }
    if (lastPage === 'events') renderEvents();
    if (lastPage === 'messages') {
      try {
        const c = JSON.parse(sessionStorage.getItem('cn_last_convo'));
        // ownerId check: never reopen a conversation saved by a different account on this tab
        if (c && c.userId && c.ownerId === session.user.id) openConvo(c.userId, c.info, c.listingId);
      } catch (e) { /* corrupt saved value — ignore, student just sees the convo list */ }
    }
  } else {
    showPage('feed');
  }
  // Just clicked the email-verification link → Supabase set the session and redirected here.
  if (/[#&]type=signup/.test(window.location.hash)) {
    toast('Email verified — welcome to Nestrel!');
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  // Back from Google on an account that is already set up: an ordinary login.
  if (_fromGoogle) {
    toast('Welcome back, ' + profile.first_name + '!');
    if (/access_token/.test(window.location.hash)) history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  checkStudentNotifications(session.user.id);
  startGlobalMsgListener(session.user.id);
  startNotifListener(session.user.id);
  startProfileListener(session.user.id);
}

// Back from Google: say so straight away, so the wait is never a blank screen.
if (_fromGoogle && !adminPreviewMode && !_recoveryMode) signinWaitShow();
bootRestore()
  .catch(e => {
    console.error('[boot] could not finish starting', e);
    // Only take the screen for someone who was signing in and never got in. A visitor who was
    // never signed in still has the front page; a student already in the app (sUser is set) keeps
    // it, because a late hiccup (a live listener, say) must not cover a page that works.
    if (!sUser && (_fromGoogle || getPriorUser())) signinWaitTrouble();
  })
  .finally(signinWaitDone);
