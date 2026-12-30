/* Tourenplaner – Client-seitige App.
 * Login/Daten: Firebase (Authentication + Firestore).
 * Geokodierung via OpenStreetMap Nominatim, Routing/Distanzmatrix via OSRM (project-osrm.org).
 */
import { onAuthChange, login, logout, ensureUserDoc } from "./js/firebase-app.js?v=20261230a";
import {
  subscribeCustomers,
  addCustomer,
  saveGeocodeResult,
  addVisit,
  updateVisitOutcome,
  cancelVisitOutcome,
  completeTodo,
  setOpenTodo,
  setPensionsrueckstellungen,
  backfillMissingProvisions,
  getCustomersForOwner,
  addContact,
  removeContact,
  getVisits,
  getFinancials,
  importStaticAddresses,
  runImportPlan,
  getAllCustomers,
  getCustomer,
  mergeIntoCustomer,
  mergeDuplicateFirms,
  markNotDuplicate,
  countOwnCustomers,
  listUsers,
  addTag,
  removeTag,
  backfillSourceTag,
  updateUserProfile,
  lookupFirmKeys,
  rebuildKeysAndPools,
  excludeFirms,
  restoreFirms,
} from "./js/data-store.js?v=20261230a";
import { FUNCTIONS, functionLabel, normalizeFunctions } from "./js/roles.js?v=20261230a";
import { parseNorthDataCsv, decodeCsvBytes } from "./js/northdata-import.js?v=20261230a";
import {
  initCalls,
  onCustomersChanged,
  onEnterCallView,
  renderPresalesStats,
  populateAssignSelects,
  buildFirmActivitySection,
  firmStatusHtml,
  callFirm,
} from "./js/calls-ui.js?v=20261230a";
import { initAppointments, onEnterApptView, renderApptStats, refreshTileCount } from "./js/appointments-ui.js?v=20261230a";
import { buildIndex, addToIndex, findMatches, findDuplicateGroups, buildDedupKeys } from "./js/dedup.js?v=20261230a";
import { pickSaying } from "./js/sayings.js?v=20261230a";
import { TAG_OPTIONS } from "./js/tags.js?v=20261230a";
import { initCalendly, initCalendlyOverlay, renderTerminlinkView, openSendDialog, resetCalendlyCache, isCalendlyUrl, partnerSource } from "./js/calendly.js?v=20261230a";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const OSRM_TABLE_URL = "https://router.project-osrm.org/table/v1/driving/";
const OSRM_ROUTE_URL = "https://router.project-osrm.org/route/v1/driving/";
const NOMINATIM_DELAY_MS = 1100; // Nominatim-Nutzungsrichtlinie: max. 1 Anfrage/Sekunde
const MAX_MULTISTART_N = 120;
const GOOGLE_MAPS_CHUNK = 10;

// Provisions-Standardsaetze (netto, editierbar bei der Eingabe) - werden
// sofort beim Eintragen des Besuchsergebnisses verbucht:
// - nur Mitgliedschaft (kein Beratungstermin)
// - nur Beratungstermin vereinbart (keine Mitgliedschaft)
// - Beratungstermin UND direkt eine Mitgliedschaft zusammen
const MEMBERSHIP_DEFAULT_AMOUNT = 150;
const CONSULT_NO_AMOUNT = 112.5;
const CONSULT_YES_AMOUNT = 200;

const els = {};
let map = null;
let mapLayer = null;

const state = {
  user: null, // { uid, email }
  role: "colleague",
  functions: [], // "presales" | "werber" | "makler" (siehe js/roles.js)
  canSeeFinancials: false,
  customers: [], // aktuelle Firestore-Kundenliste (je nach scope)
  byCity: {},
  scopeAll: false,
  unsubscribeCustomers: null,
  gpsCoords: null,
  pendingConfirm: null, // { customerId, meta, details, visitId }
  pendingCancel: null, // { customerId, visitId, field }
  activeSearchFilter: "alle", // siehe Filter-Knoepfe in der Suche
  searchLimit: 60,
  searchSort: "name", // name | ort | plz | strasse
  selected: new Set(), // ausgewaehlte Firmen (IDs) in der Suche
  lastSearchList: [],
  allCustomers: [], // inkl. selbst abgewaehlter Firmen
  excludedCustomers: [], // von mir abgewaehlte Firmen
  openCustomerId: new URLSearchParams(location.search).get("customer") || null,
  customerPageScrolled: false,
  dedupIndex: null, // { index, loadedAt } - alle Firmen fuer die Dublettenpruefung
  pendingAdd: null, // { fields, matches } - "Neue Firma" wartet auf Entscheidung
  importPlan: null, // vorbereiteter North-Data-Import (siehe onAdminImportClick)
};

document.addEventListener("DOMContentLoaded", init);

function init() {
  cacheEls();
  bindStaticEvents();
  initCalls({
    state,
    navigate,
    currentView,
    toast,
    canCall: () => state.role === "owner" || state.functions.includes("presales"),
  });
  initAppointments({ state, navigate, currentView, toast });
  initCalendly({ state, toast, listUsers });
  initCalendlyOverlay();
  onAuthChange(handleAuthChange);
}

function cacheEls() {
  els.userBar = document.getElementById("user-bar");
  els.userInfo = document.getElementById("user-info");
  els.scopeToggleLabel = document.getElementById("scope-toggle-label");
  els.scopeToggle = document.getElementById("scope-toggle");
  els.logoutBtn = document.getElementById("logout-btn");

  els.loginPanel = document.getElementById("login-panel");
  els.loginForm = document.getElementById("login-form");
  els.loginEmail = document.getElementById("login-email");
  els.loginPassword = document.getElementById("login-password");
  els.loginError = document.getElementById("login-error");

  els.appRoot = document.getElementById("app-root");

  els.searchInput = document.getElementById("customer-search");
  els.searchResults = document.getElementById("search-results");
  els.searchEmpty = document.getElementById("search-empty");
  els.filterChips = document.querySelectorAll(".search-filters .filter-chip");
  els.searchCount = document.getElementById("search-count");
  els.searchMore = document.getElementById("search-more");
  els.searchSort = document.getElementById("search-sort");
  els.searchSelectAll = document.getElementById("search-select-all");
  els.selectionBar = document.getElementById("selection-bar");
  els.selectionCount = document.getElementById("selection-count");
  els.selPrint = document.getElementById("sel-print");
  els.selExclude = document.getElementById("sel-exclude");
  els.selRestore = document.getElementById("sel-restore");
  els.selClear = document.getElementById("sel-clear");
  els.excludeOverlay = document.getElementById("exclude-overlay");
  els.selectionPrint = document.getElementById("selection-print");

  els.addCustomerToggle = document.getElementById("add-customer-toggle");
  els.addCustomerForm = document.getElementById("add-customer-form");
  els.addCustomerStatus = document.getElementById("add-customer-status");

  els.importPanel = document.getElementById("import-panel");
  els.importBtn = document.getElementById("import-btn");
  els.importStatus = document.getElementById("import-status");

  els.adminImportPanel = document.getElementById("admin-import-panel");
  els.adminImportToggle = document.getElementById("admin-import-toggle");
  els.adminImportBody = document.getElementById("admin-import-body");
  els.adminImportUser = document.getElementById("admin-import-user");
  els.adminImportFile = document.getElementById("admin-import-file");
  els.adminImportBtn = document.getElementById("admin-import-btn");
  els.adminImportProgress = document.getElementById("admin-import-progress");
  els.adminImportProgressFill = document.getElementById("admin-import-progress-fill");
  els.adminImportStatus = document.getElementById("admin-import-status");
  els.adminImportPreview = document.getElementById("admin-import-preview");
  els.addCustomerDupe = document.getElementById("add-customer-dupe");
  els.dupeSearchBtn = document.getElementById("dupe-search-btn");
  els.dupeSearchStatus = document.getElementById("dupe-search-status");
  els.dupeGroups = document.getElementById("dupe-groups");
  els.backfillBtn = document.getElementById("backfill-btn");
  els.backfillStatus = document.getElementById("backfill-status");
  els.printListUser = document.getElementById("print-list-user");
  els.printListBtn = document.getElementById("print-list-btn");
  els.printListStatus = document.getElementById("print-list-status");

  els.viewBar = document.getElementById("view-bar");
  els.viewTitle = document.getElementById("view-title");
  els.homeGreeting = document.getElementById("home-greeting");
  els.homeRoles = document.getElementById("home-roles");
  els.tileZahlenLabel = document.getElementById("tile-zahlen-label");
  els.usersPanel = document.getElementById("users-panel");
  els.usersToggle = document.getElementById("users-toggle");
  els.usersBody = document.getElementById("users-body");
  els.usersList = document.getElementById("users-list");
  els.usersStatus = document.getElementById("users-status");

  els.welcomeBanner = document.getElementById("welcome-banner");
  els.welcomeText = document.getElementById("welcome-text");
  els.welcomeClose = document.getElementById("welcome-close");

  els.dashboardPanel = document.getElementById("dashboard-panel");
  els.statCustomers = document.getElementById("stat-customers");
  els.statVisits = document.getElementById("stat-visits");
  els.statMemberships = document.getElementById("stat-memberships");
  els.statConsultations = document.getElementById("stat-consultations");
  els.statTodos = document.getElementById("stat-todos");
  els.statProvision = document.getElementById("stat-provision");
  els.dashboardBreakdown = document.getElementById("dashboard-breakdown");
  els.dashboardBreakdownBody = document.getElementById("dashboard-breakdown-body");
  els.statTiles = document.querySelectorAll(".stat-tile");
  els.statDetailOverlay = document.getElementById("stat-detail-overlay");
  els.statDetailClose = document.getElementById("stat-detail-close");
  els.statDetailTitle = document.getElementById("stat-detail-title");
  els.statDetailSubtitle = document.getElementById("stat-detail-subtitle");
  els.statDetailBody = document.getElementById("stat-detail-body");

  els.cancelOverlay = document.getElementById("cancel-overlay");
  els.cancelLabel = document.getElementById("cancel-label");
  els.cancelCompany = document.getElementById("cancel-company");
  els.cancelAmount = document.getElementById("cancel-amount");
  els.cancelConfirmBtn = document.getElementById("cancel-confirm-btn");
  els.cancelCancelBtn = document.getElementById("cancel-cancel-btn");
  els.backfillProvisionsBtn = document.getElementById("backfill-provisions-btn");
  els.backfillProvisionsStatus = document.getElementById("backfill-provisions-status");

  els.deeplinkPanel = document.getElementById("deeplink-panel");
  els.deeplinkBackBtn = document.getElementById("deeplink-back-btn");
  els.deeplinkBody = document.getElementById("deeplink-body");

  els.ncTagsOptions = document.getElementById("nc-tags-options");

  els.citySelect = document.getElementById("city-select");
  els.streetSelect = document.getElementById("street-select");
  els.startModeRadios = document.querySelectorAll('input[name="start-mode"]');
  els.startAddressSelect = document.getElementById("start-address-select");
  els.startFreeAddress = document.getElementById("start-free-address");
  els.gpsStatus = document.getElementById("gps-status");
  els.destinationEnabled = document.getElementById("destination-enabled");
  els.destinationAddress = document.getElementById("destination-address");
  els.destinationHint = document.getElementById("destination-hint");
  els.returnToStartField = document.getElementById("return-to-start-field");
  els.returnToStart = document.getElementById("return-to-start");
  els.computeBtn = document.getElementById("compute-btn");
  els.progress = document.getElementById("progress");
  els.progressFill = document.getElementById("progress-fill");
  els.progressLabel = document.getElementById("progress-label");
  els.resultsPanel = document.getElementById("results-panel");
  els.resultsTitle = document.getElementById("results-title");
  els.resultsDirectHint = document.getElementById("results-direct-hint");
  els.mapsLinksToggle = document.getElementById("maps-links-toggle");
  els.mapsLinks = document.getElementById("maps-links");
  els.printBtn = document.getElementById("print-btn");
  els.mapDiv = document.getElementById("map");
  els.stopList = document.getElementById("stop-list");
  els.unresolved = document.getElementById("unresolved");
  els.unresolvedList = document.getElementById("unresolved-list");

  els.confirmOverlay = document.getElementById("confirm-overlay");
  els.confirmStepVisit = document.getElementById("confirm-step-visit");
  els.confirmCompany = document.getElementById("confirm-company");
  els.confirmBtn = document.getElementById("confirm-btn");
  els.confirmCancel = document.getElementById("confirm-cancel");
  els.confirmStepOutcome = document.getElementById("confirm-step-outcome");
  els.confirmCompany2 = document.getElementById("confirm-company-2");
  els.provisionAmountField = document.getElementById("provision-amount-field");
  els.provisionAmount = document.getElementById("provision-amount");
  els.consultationDatetime = document.getElementById("consultation-datetime");
  els.consultationDate = document.getElementById("consultation-date");
  els.consultationTime = document.getElementById("consultation-time");
  els.outcomeSaveBtn = document.getElementById("outcome-save-btn");
  els.outcomeSkipBtn = document.getElementById("outcome-skip-btn");
  els.yesnoToggles = document.querySelectorAll(".yesno-toggle");
}

function bindStaticEvents() {
  els.loginForm.addEventListener("submit", onLoginSubmit);
  els.logoutBtn.addEventListener("click", () => {
    // naechste Anmeldung bekommt wieder eine Begruessung mit neuem Satz
    clearSessionGreeting();
    logout();
  });
  els.scopeToggle.addEventListener("change", onScopeToggle);

  els.searchInput.addEventListener("input", onSearchInput);
  els.filterChips.forEach((b) => b.addEventListener("click", () => onFilterChipClick(b.dataset.filter)));
  els.searchSort.addEventListener("change", () => {
    state.searchSort = els.searchSort.value;
    try {
      localStorage.setItem("gbvm-search-sort", state.searchSort);
    } catch (e) {
      /* egal */
    }
    applySearchFiltersAndRender();
  });
  try {
    const savedSort = localStorage.getItem("gbvm-search-sort");
    if (savedSort && SEARCH_SORTS[savedSort]) {
      state.searchSort = savedSort;
      els.searchSort.value = savedSort;
    }
  } catch (e) {
    /* egal */
  }
  els.searchSelectAll.addEventListener("change", () => {
    state.lastSearchList.forEach((c) => (els.searchSelectAll.checked ? state.selected.add(c.id) : state.selected.delete(c.id)));
    applySearchFiltersAndRender();
  });
  els.selClear.addEventListener("click", () => {
    state.selected.clear();
    applySearchFiltersAndRender();
  });
  els.selPrint.addEventListener("click", printSelection);
  els.selExclude.addEventListener("click", () => openExcludeDialog(selectedFirms()));
  els.selRestore.addEventListener("click", onRestoreSelected);
  document.querySelectorAll("#exclude-reasons .choice-btn").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("#exclude-reasons .choice-btn").forEach((x) => x.classList.toggle("active", x === b));
      state.excludeReason = b.dataset.reason;
    })
  );
  document.getElementById("exclude-cancel").addEventListener("click", () => els.excludeOverlay.classList.add("hidden"));
  document.getElementById("exclude-confirm").addEventListener("click", onExcludeConfirm);
  els.searchMore.addEventListener("click", () => {
    state.searchLimit += 60;
    applySearchFiltersAndRender();
  });
  document.getElementById("fin-check-btn").addEventListener("click", onFinCheckClick);
  document.getElementById("fin-csv-btn").addEventListener("click", onFinCsvClick);

  els.addCustomerForm.addEventListener("submit", onAddCustomerSubmit);
  ["nc-unternehmen", "nc-plz", "nc-ort", "nc-telefon"].forEach((id) => {
    document.getElementById(id).addEventListener("input", scheduleLiveDupeCheck);
  });
  els.addCustomerDupe.addEventListener("click", onDupeBoxClick);
  els.dupeSearchBtn.addEventListener("click", onDupeSearchClick);
  document.getElementById("rebuild-keys-btn").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const status = document.getElementById("rebuild-keys-status");
    btn.disabled = true;
    try {
      const r = await rebuildKeysAndPools((done, total) => (status.textContent = "Aktualisiere … " + done + "/" + total));
      status.textContent = "Fertig: " + r.firms + " Firmen geprüft, " + r.fixed + " Firmen den Personen mit Terminen zugeordnet.";
    } catch (err) {
      status.textContent = "Fehler: " + err.message;
    } finally {
      btn.disabled = false;
    }
  });
  els.importBtn.addEventListener("click", onImportClick);

  els.adminImportBtn.addEventListener("click", onAdminImportClick);
  els.backfillBtn.addEventListener("click", onBackfillClick);
  els.printListBtn.addEventListener("click", onPrintListClick);


  els.citySelect.addEventListener("change", onCityChange);
  els.streetSelect.addEventListener("change", refreshStartAddressOptions);
  els.startModeRadios.forEach((r) => r.addEventListener("change", onStartModeChange));
  els.destinationEnabled.addEventListener("change", onDestinationToggle);
  els.computeBtn.addEventListener("click", onComputeClick);
  els.mapsLinksToggle.addEventListener("click", () => els.mapsLinks.classList.toggle("hidden"));
  els.printBtn.addEventListener("click", () => window.print());

  els.confirmBtn.addEventListener("click", onConfirmVisitClick);
  els.confirmCancel.addEventListener("click", closeConfirmOverlay);
  els.outcomeSaveBtn.addEventListener("click", onOutcomeSaveClick);
  els.outcomeSkipBtn.addEventListener("click", closeConfirmOverlay);
  els.yesnoToggles.forEach((toggle) => {
    toggle.querySelectorAll(".yesno-btn").forEach((btn) => {
      btn.addEventListener("click", () => onYesNoClick(toggle, btn));
    });
  });

  els.backfillProvisionsBtn.addEventListener("click", onBackfillProvisionsClick);

  els.statTiles.forEach((btn) => btn.addEventListener("click", () => openStatDetail(btn.dataset.stat)));
  els.statDetailClose.addEventListener("click", () => els.statDetailOverlay.classList.add("hidden"));

  els.welcomeClose.addEventListener("click", () => els.welcomeBanner.classList.add("hidden"));

  els.cancelConfirmBtn.addEventListener("click", onCancelConfirmClick);
  els.cancelCancelBtn.addEventListener("click", closeCancelOverlay);

  els.deeplinkBackBtn.addEventListener("click", closeCustomerPage);

  document.addEventListener("click", (ev) => {
    const link = ev.target.closest(".open-customer-link");
    if (!link) return;
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button === 1) return;
    ev.preventDefault();
    els.statDetailOverlay.classList.add("hidden");
    openCustomerPage(link.dataset.customerId);
  });

  window.addEventListener("popstate", syncFromUrl);
  window.addEventListener("hashchange", syncFromUrl);
  document.addEventListener("click", (ev) => {
    const nav = ev.target.closest("[data-nav]");
    if (!nav) return;
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button === 1) return;
    ev.preventDefault();
    // Auf der Firmen-Seite fuehrt der Knopf zurueck in die vorige Ansicht
    if (nav.classList.contains("back-home") && currentView() === "firma") {
      closeCustomerPage();
      return;
    }
    navigate(nav.dataset.nav);
  });

  populateTagCheckboxes();
}

// ---------- Auth ----------

async function onLoginSubmit(ev) {
  ev.preventDefault();
  els.loginError.classList.add("hidden");
  try {
    await login(els.loginEmail.value.trim(), els.loginPassword.value);
  } catch (err) {
    els.loginError.textContent = "Anmeldung fehlgeschlagen: " + friendlyAuthError(err);
    els.loginError.classList.remove("hidden");
  }
}

function friendlyAuthError(err) {
  const code = err && err.code ? err.code : "";
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found")) {
    return "E-Mail oder Passwort ist falsch.";
  }
  if (code.includes("too-many-requests")) {
    return "Zu viele Versuche, bitte kurz warten.";
  }
  return err.message || "Unbekannter Fehler.";
}

async function handleAuthChange(user) {
  if (state.unsubscribeCustomers) {
    state.unsubscribeCustomers();
    state.unsubscribeCustomers = null;
  }

  if (!user) {
    state.user = null;
    els.loginPanel.classList.remove("hidden");
    els.appRoot.classList.add("hidden");
    els.userBar.classList.add("hidden");
    return;
  }

  const profile = await ensureUserDoc(user);
  state.user = { uid: user.uid, email: user.email, name: profile.name || user.email };
  state.role = profile.role || "colleague";
  state.functions = normalizeFunctions(profile.functions);
  state.canSeeFinancials =
    state.role === "owner" || Boolean(profile.financialsAccess) || (profile.functions || []).includes("makler");

  els.loginPanel.classList.add("hidden");
  els.appRoot.classList.remove("hidden");
  els.userBar.classList.remove("hidden");
  const roleParts = state.functions.map(functionLabel);
  if (state.role === "owner") roleParts.unshift("Admin");
  els.userInfo.textContent = state.user.name + (roleParts.length ? " (" + roleParts.join(", ") + ")" : "");
  // Alle im Team sehen alle Firmen (Finanzkennzahlen bleiben gesperrt) -
  // standardmaessig startet die Liste aber mit den eigenen Firmen.
  els.scopeToggleLabel.classList.toggle("hidden", state.role !== "owner");
  // Drucken: Admin ueberall, Kolleg:innen nur Tour + eigene Auswahl
  // (wird in renderView je Ansicht gesetzt)
  document.body.classList.toggle("no-print", state.role !== "owner");
  els.scopeToggle.checked = false;
  state.scopeAll = false;

  renderHome();
  renderView();
  maybeShowIntro();

  els.adminImportPanel.classList.toggle("hidden", state.role !== "owner");
  els.usersPanel.classList.toggle("hidden", state.role !== "owner");
  if (state.role === "owner") {
    populateAdminImportUsers();
    populatePrintListUsers();
  }

  subscribeToCustomers();
}

// ---------- Motivierende Saetze + Begruessung nach dem Login ----------
// Die Saetze stehen in js/sayings.js. Pro Anmeldung wird EIN Satz
// gewaehlt (passend zu Funktion, Tageszeit, Wochentag) und im
// sessionStorage gemerkt: Die Begruessung und die Startseite zeigen
// denselben Satz, auch nach einem Neuladen der Seite.

function sessionKey(name) {
  return "gbvm-" + name + "-" + (state.user ? state.user.uid : "x");
}

function sessionSaying() {
  let saying = null;
  try {
    saying = sessionStorage.getItem(sessionKey("saying"));
  } catch (e) {
    /* privater Modus */
  }
  if (!saying) {
    saying = pickSaying(state.functions);
    try {
      sessionStorage.setItem(sessionKey("saying"), saying);
    } catch (e) {
      /* egal */
    }
  }
  return saying;
}

function randomSaying() {
  return sessionSaying();
}

function clearSessionGreeting() {
  try {
    sessionStorage.removeItem(sessionKey("saying"));
    sessionStorage.removeItem(sessionKey("intro"));
  } catch (e) {
    /* egal */
  }
}

// Vollbild-Begruessung: nur einmal pro Anmeldung (nicht bei jedem Neuladen).
function maybeShowIntro() {
  let shown = false;
  try {
    shown = sessionStorage.getItem(sessionKey("intro")) === "1";
    sessionStorage.setItem(sessionKey("intro"), "1");
  } catch (e) {
    shown = false;
  }
  if (shown) return;

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const first = friendlyFirstName(state.user.name);
  const overlay = document.createElement("div");
  overlay.className = "intro-overlay" + (reduced ? " reduced" : "");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "Begrüßung");
  overlay.innerHTML =
    '<div class="intro-inner">' +
    '<img src="assets/gbvm-logo-weiss.svg" alt="G.B.V.M. GmbH" class="intro-logo">' +
    '<p class="intro-kennung">Finanzen | Vorsorge | Versichern | Immobilien</p>' +
    '<h2 class="intro-title">Willkommen zurück' + (first ? ", " + escapeHtml(first) : "") + "</h2>" +
    '<p class="intro-saying">' + escapeHtml(sessionSaying()) + "</p>" +
    '<span class="intro-rule"></span>' +
    '<p class="intro-skip">Tippen, um direkt loszulegen</p>' +
    "</div>";
  document.body.appendChild(overlay);

  let closed = false;
  // skipped = vom Nutzer uebersprungen -> nur ganz kurz ausblenden
  const close = (skipped) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey, true);
    if (reduced) {
      overlay.remove();
      return;
    }
    if (skipped) overlay.style.transitionDuration = "0.2s";
    overlay.classList.add("leaving");
    setTimeout(() => overlay.remove(), skipped ? 220 : 600);
  };
  const onKey = () => close(true);
  overlay.addEventListener("click", () => close(true));
  overlay.addEventListener("touchstart", () => close(true), { passive: true });
  document.addEventListener("keydown", onKey, true);
  // Anzeigedauer: genug Zeit, den Spruch in Ruhe zu lesen. Grundzeit ca.
  // 6 Sekunden, bei langen Spruechen bis zu 2,5 Sekunden mehr.
  const sayingLength = (sessionSaying() || "").length;
  const extraForLength = Math.min(2500, Math.max(0, sayingLength - 70) * 40);
  setTimeout(() => close(false), (reduced ? 4000 : 5900) + extraForLength);
}

function friendlyFirstName(name) {
  const raw = (name || "").trim();
  if (!raw) return "";
  const base = raw.includes("@") ? raw.split("@")[0] : raw;
  const first = base.split(/[\s._-]/)[0];
  if (!first) return "";
  return first.charAt(0).toUpperCase() + first.slice(1);
}

function showWelcomeBanner(name) {
  const firstName = friendlyFirstName(name);
  const saying = sessionSaying();
  els.welcomeText.textContent = "Willkommen zurück" + (firstName ? ", " + firstName : "") + "! " + saying;
  els.welcomeBanner.classList.remove("hidden");
  // Animation neu starten, falls die Bannerklasse schon einmal genutzt wurde.
  els.welcomeBanner.style.animation = "none";
  void els.welcomeBanner.offsetWidth;
  els.welcomeBanner.style.animation = "";
}

async function populateUserSelect(selectEl) {
  selectEl.innerHTML = "";
  try {
    const users = (await listUsers()).filter((u) => u.uid !== state.user.uid);
    if (!users.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "-- noch niemand angemeldet --";
      selectEl.appendChild(opt);
      return;
    }
    users
      .sort((a, b) => (a.email || "").localeCompare(b.email || "", "de"))
      .forEach((u) => {
        const opt = document.createElement("option");
        opt.value = u.uid;
        opt.textContent = u.name || u.email || u.uid;
        selectEl.appendChild(opt);
      });
  } catch (err) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Fehler beim Laden der Nutzerliste";
    selectEl.appendChild(opt);
    console.error(err);
  }
}

async function populateAdminImportUsers() {
  await populateUserSelect(els.adminImportUser);
  const own = document.createElement("option");
  own.value = state.user.uid;
  own.textContent = "Mich (Admin) – vorhandene Firmen nur ergänzen, niemandem zuordnen";
  els.adminImportUser.insertBefore(own, els.adminImportUser.firstChild);
  els.adminImportUser.value = state.user.uid;
}

// Kundenliste drucken: eigene Firmen vorausgewaehlt; "owner" kann auch
// fuer jede andere Person drucken (alle anderen ebenfalls, da alle im Team
// alle Firmen sehen).
async function populatePrintListUsers() {
  const sel = els.printListUser;
  const keep = sel.value;
  sel.innerHTML = "";
  const own = document.createElement("option");
  own.value = state.user.uid;
  own.textContent = "Meine Firmen (" + (state.user.name || state.user.email) + ")";
  sel.appendChild(own);
  try {
    const users = (await listUsers()).filter((u) => u.uid !== state.user.uid);
    users
      .sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || "", "de"))
      .forEach((u) => {
        const opt = document.createElement("option");
        opt.value = u.uid;
        opt.textContent = u.name || u.email || u.uid;
        sel.appendChild(opt);
      });
  } catch (err) {
    console.error(err);
  }
  if (keep && Array.from(sel.options).some((o) => o.value === keep)) sel.value = keep;
}

function onScopeToggle() {
  state.scopeAll = els.scopeToggle.checked;
  subscribeToCustomers();
}

function subscribeToCustomers() {
  if (state.unsubscribeCustomers) {
    state.unsubscribeCustomers();
    state.unsubscribeCustomers = null;
  }
  const scope = state.scopeAll ? { all: true } : { ownerUid: state.user.uid };
  state.unsubscribeCustomers = subscribeCustomers(
    scope,
    (rows) => {
      // Von mir abgewaehlte Firmen bleiben in der Datenbank, werden mir aber
      // in Suche, Tour und Anrufliste nicht mehr angezeigt.
      const me = state.user.uid;
      state.allCustomers = rows;
      state.excludedCustomers = rows.filter((c) => (c.excludedBy || []).includes(me));
      state.customers = rows.filter((c) => !(c.excludedBy || []).includes(me));
      regroupByCity();
      populateCitySelect();
      if (selectedCities().length) onCityChange();
      maybeShowImportPanel();
      refreshDashboard();
      refreshCustomerPage();
      onCustomersChanged();
      if (currentView() === "suche") applySearchFiltersAndRender();
    },
    (err) => {
      console.error(err);
      alert("Kundendaten konnten nicht geladen werden: " + err.message);
    }
  );
}

function maybeShowImportPanel() {
  // Die urspruengliche 215er-Liste soll nur "owner" selbst importieren
  // koennen - Kollegen bekommen ihre Kunden per Kunden Import oder
  // legen sie einzeln ueber "Kunde hinzufuegen" an.
  const show = state.role === "owner" && !state.scopeAll && state.customers.length === 0;
  els.importPanel.classList.toggle("hidden", !show);
}

// ---------- Dashboard ----------
//
// Alle Zahlen kommen direkt aus der bereits geladenen Kundenliste
// (state.customers) - kein separates Firestore-Query/Index noetig. Besuche,
// Mitgliedschaft und Beratungstermin sind dafuer als "letzter Stand" am
// Kundendokument gespiegelt (siehe updateVisitOutcome in data-store.js).

// Zahlen im Dashboard: "owner" sieht je nach Schalter eigene oder alle,
// Kolleg:innen immer nur die eigenen - auch wenn sie "Alle Firmen
// anzeigen" eingeschaltet haben (das dient nur der Suche/Tour).
function dashboardCustomers() {
  if (state.role === "owner") return state.customers;
  return state.customers.filter((c) => c.ownerUid === state.user.uid || (c.poolUids || []).includes(state.user.uid));
}

function refreshDashboard() {
  const customers = dashboardCustomers();
  els.statCustomers.textContent = String(customers.length);
  els.statVisits.textContent = String(customers.filter((c) => c.lastVisitedAt).length);
  els.statMemberships.textContent = String(customers.filter((c) => c.membershipSigned).length);
  els.statConsultations.textContent = String(customers.filter((c) => c.consultationRequested).length);
  els.statTodos.textContent = String(customers.filter((c) => c.openTodo && c.openTodo.text).length);
  els.statProvision.textContent = formatEuroPrecise(customers.reduce((sum, c) => sum + (c.totalProvision || 0), 0));

  if (state.role === "owner" && state.scopeAll) {
    renderDashboardBreakdown();
    els.dashboardBreakdown.classList.remove("hidden");
  } else {
    els.dashboardBreakdown.classList.add("hidden");
  }
}

async function renderDashboardBreakdown() {
  let users = [];
  try {
    users = await listUsers();
  } catch (err) {
    console.error(err);
  }
  const nameByUid = {};
  users.forEach((u) => (nameByUid[u.uid] = u.name || u.email || u.uid));

  const perUid = {};
  function bucket(uid) {
    if (!perUid[uid]) perUid[uid] = { customers: 0, visits: 0, memberships: 0, consultations: 0, provision: 0 };
    return perUid[uid];
  }
  state.customers.forEach((c) => {
    const b = bucket(c.ownerUid);
    b.customers++;
    if (c.lastVisitedAt) b.visits++;
    if (c.membershipSigned) b.memberships++;
    if (c.consultationRequested) b.consultations++;
    b.provision += c.totalProvision || 0;
  });

  els.dashboardBreakdownBody.innerHTML = "";
  Object.keys(perUid)
    .sort((a, b) => (nameByUid[a] || a).localeCompare(nameByUid[b] || b, "de"))
    .forEach((uid) => {
      const row = perUid[uid];
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" +
        escapeHtml(nameByUid[uid] || uid) +
        "</td><td>" +
        row.customers +
        "</td><td>" +
        row.visits +
        "</td><td>" +
        row.memberships +
        "</td><td>" +
        row.consultations +
        "</td><td>" +
        escapeHtml(formatEuroPrecise(row.provision)) +
        "</td>";
      els.dashboardBreakdownBody.appendChild(tr);
    });
}

// ---------- Dashboard-Aufschlüsselung nach Monat ----------
//
// "Kunden angelegt" laesst sich direkt aus state.customers ableiten.
// Besuche/Mitglieder/Termine/Provision haengen dagegen am einzelnen
// Besuchsdatum, nicht am "letzter Stand" auf dem Kundendokument - dafuer
// werden die Besuchs-Unterdokumente aller sichtbaren Kunden geladen (nur
// bei Klick, nicht bei jedem Dashboard-Refresh).

const STAT_LABELS = {
  customers: "Kunden angelegt",
  visits: "Besuche",
  memberships: "BdSt-Mitgliedschaften",
  consultations: "Beratungstermine",
  todos: "Wiedervorlagen",
  provision: "Kennzahl (netto)",
};

function monthKeyFromDate(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

function monthLabelFromKey(key) {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
}

function toJsDate(ts) {
  if (!ts) return null;
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return isNaN(d.getTime()) ? null : d;
}

function sortedMonthlyRows(buckets) {
  return Object.keys(buckets)
    .sort((a, b) => (a < b ? 1 : -1))
    .map((key) => ({ label: monthLabelFromKey(key), value: buckets[key] }));
}

function renderMonthlyTable(container, rows, valueLabel, isEuro) {
  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Keine Daten vorhanden.";
    container.appendChild(p);
    return;
  }
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  const totalP = document.createElement("p");
  totalP.className = "stat-detail-total";
  totalP.innerHTML = "<strong>Gesamt: " + escapeHtml(isEuro ? formatEuroPrecise(total) : String(total)) + "</strong>";
  container.appendChild(totalP);

  const wrap = document.createElement("div");
  wrap.className = "table-scroll";
  const table = document.createElement("table");
  table.className = "stat-detail-table";
  const bodyRows = rows
    .map(
      (r) =>
        "<tr><td>" + escapeHtml(r.label) + '</td><td class="num">' + escapeHtml(isEuro ? formatEuroPrecise(r.value) : String(r.value)) + "</td></tr>"
    )
    .join("");
  table.innerHTML = "<thead><tr><th>Monat</th><th>" + escapeHtml(valueLabel) + "</th></tr></thead><tbody>" + bodyRows + "</tbody>";
  wrap.appendChild(table);
  container.appendChild(wrap);
}

async function loadAllVisitsForCustomers(customers, onProgress) {
  const all = [];
  const BATCH = 8;
  for (let i = 0; i < customers.length; i += BATCH) {
    const batch = customers.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((c) => getVisits(c.id).catch(() => [])));
    results.forEach((visits, idx) => {
      const cust = batch[idx];
      visits.forEach((v) => all.push({ ...v, customerId: cust.id, unternehmen: cust.unternehmen }));
    });
    if (onProgress) onProgress(Math.min(i + BATCH, customers.length), customers.length);
  }
  return all;
}

// Klickbare Liste einzelner Kunden unter der Monatstabelle im Dashboard-
// Drilldown, damit man direkt zur Kundenseite springen kann (z.B. um eine
// Aufnahme/einen Termin zu korrigieren/stornieren).
function renderCustomerLinkList(container, entries) {
  if (!entries.length) return;
  const heading = document.createElement("h3");
  heading.className = "stat-detail-sub-heading";
  heading.textContent = "Einzelne Kunden";
  container.appendChild(heading);

  const ul = document.createElement("ul");
  ul.className = "stat-detail-customer-list";
  entries
    .slice()
    .sort((a, b) => b.date - a.date)
    .forEach((e) => {
      const li = document.createElement("li");
      const meta = [e.date.toLocaleDateString("de-DE")];
      if (e.valueText) meta.push(e.valueText);
      li.innerHTML =
        '<a href="?customer=' +
        encodeURIComponent(e.customerId) +
        '" class="open-customer-link" data-customer-id="' +
        escapeHtml(e.customerId) +
        '">' +
        escapeHtml(e.unternehmen) +
        "</a>" +
        '<span class="stat-detail-customer-meta">' +
        escapeHtml(meta.join(" · ")) +
        "</span>";
      ul.appendChild(li);
    });
  container.appendChild(ul);
}

// Wiedervorlagen-Übersicht: komplett aus state.customers (openTodo ist am
// Kundendokument gespiegelt, siehe addVisit in data-store.js) - kein
// Extra-Fetch der Besuchs-Unterdokumente noetig, anders als bei den
// anderen Dashboard-Kacheln. "erledigt" gibt es hier bewusst nicht direkt
// (nur read-only Übersicht) - dafür auf die Kundenseite durchklicken.
function renderTodoOverview(container) {
  const withTodo = dashboardCustomers().filter((c) => c.openTodo && c.openTodo.text);
  if (!withTodo.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Keine offenen ToDos.";
    container.appendChild(p);
    return;
  }
  withTodo.sort((a, b) => {
    const da = a.openTodo.dueDate || "9999-99-99";
    const db = b.openTodo.dueDate || "9999-99-99";
    return da < db ? -1 : da > db ? 1 : 0;
  });

  const ul = document.createElement("ul");
  ul.className = "stat-detail-customer-list";
  withTodo.forEach((c) => {
    const li = document.createElement("li");
    const dueLabel = c.openTodo.dueDate ? formatPlainDate(c.openTodo.dueDate) : "ohne Datum";
    li.innerHTML =
      '<a href="?customer=' +
      encodeURIComponent(c.id) +
      '" class="open-customer-link" data-customer-id="' +
      escapeHtml(c.id) +
      '">' +
      escapeHtml(c.unternehmen) +
      "</a>" +
      '<span class="stat-detail-customer-meta">' +
      escapeHtml(dueLabel + " · " + c.openTodo.text) +
      "</span>";
    ul.appendChild(li);
  });
  container.appendChild(ul);
}

async function openStatDetail(stat) {
  els.statDetailTitle.textContent = STAT_LABELS[stat] || stat;
  els.statDetailSubtitle.textContent = state.role === "owner" && state.scopeAll ? "Alle Firmen · aktueller Stand" : "Eigene Kunden · aktueller Stand";
  els.statDetailBody.innerHTML = "";
  els.statDetailOverlay.classList.remove("hidden");

  if (stat === "customers") {
    const buckets = {};
    const entries = [];
    dashboardCustomers().forEach((c) => {
      const d = toJsDate(c.createdAt);
      if (!d) return;
      const key = monthKeyFromDate(d);
      buckets[key] = (buckets[key] || 0) + 1;
      entries.push({ customerId: c.id, unternehmen: c.unternehmen, date: d, valueText: "" });
    });
    renderMonthlyTable(els.statDetailBody, sortedMonthlyRows(buckets), "Kunden", false);
    renderCustomerLinkList(els.statDetailBody, entries);
    return;
  }

  if (stat === "todos") {
    renderTodoOverview(els.statDetailBody);
    return;
  }

  const loading = document.createElement("p");
  loading.className = "hint";
  loading.textContent = "Lade Besuchsdaten …";
  els.statDetailBody.appendChild(loading);

  try {
    const visits = await loadAllVisitsForCustomers(dashboardCustomers(), (done, total) => {
      loading.textContent = `Lade Besuchsdaten … ${done}/${total} Kunden`;
    });
    const buckets = {};
    const entries = [];
    let isEuro = false;
    let valueLabel = "Anzahl";
    visits.forEach((v) => {
      const d = toJsDate(v.visitedAt);
      if (!d) return;
      const key = monthKeyFromDate(d);
      if (stat === "visits") {
        buckets[key] = (buckets[key] || 0) + 1;
        entries.push({ customerId: v.customerId, unternehmen: v.unternehmen, date: d, valueText: "" });
      } else if (stat === "memberships") {
        if (v.membershipSigned && !v.membershipCancelled) {
          buckets[key] = (buckets[key] || 0) + 1;
          entries.push({ customerId: v.customerId, unternehmen: v.unternehmen, date: d, valueText: "" });
        }
      } else if (stat === "consultations") {
        if (v.consultationRequested && !v.consultationCancelled) {
          buckets[key] = (buckets[key] || 0) + 1;
          entries.push({
            customerId: v.customerId,
            unternehmen: v.unternehmen,
            date: d,
            valueText: v.consultationAt ? "Termin: " + formatPlainDateTime(v.consultationAt) : "",
          });
        }
      } else if (stat === "provision") {
        if (v.provisionAmount) {
          buckets[key] = (buckets[key] || 0) + v.provisionAmount;
          entries.push({ customerId: v.customerId, unternehmen: v.unternehmen, date: d, valueText: formatEuroPrecise(v.provisionAmount) });
        }
        isEuro = true;
        valueLabel = "Kennzahl";
      }
    });
    els.statDetailBody.innerHTML = "";
    if (stat === "visits") {
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = "Zählt jeden eingetragenen Besuch, auch Mehrfachbesuche beim gleichen Kunden.";
      els.statDetailBody.appendChild(note);
    }
    renderMonthlyTable(els.statDetailBody, sortedMonthlyRows(buckets), valueLabel, isEuro);
    renderCustomerLinkList(els.statDetailBody, entries);
  } catch (err) {
    els.statDetailBody.innerHTML = "";
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Fehler beim Laden: " + err.message;
    els.statDetailBody.appendChild(p);
  }
}

// ---------- Kundenseite (Klick auf Kundennamen oder ?customer=ID per QR-Code) ----------
//
// Erreichbar entweder per Direktlink (z.B. gescannter QR-Code auf einem
// Ausdruck) oder per Klick auf einen Kundennamen irgendwo in der App
// (Suche, Tourenplaner, offene Termine). Navigation passiert client-seitig
// (history.pushState) statt per Seiten-Reload.

// Firma aus der geladenen Liste - oder (z. B. fremde Firma bei
// ausgeschaltetem "Alle Firmen anzeigen") einzeln nachladen.
async function findCustomerAnywhere(id) {
  const meta = state.customers.find((c) => c.id === id) || state.allCustomers.find((c) => c.id === id);
  if (meta) return meta;
  try {
    return await getCustomer(id);
  } catch (err) {
    console.error(err);
    return null;
  }
}

async function openCustomerPage(id) {
  const meta = await findCustomerAnywhere(id);
  if (!meta) return;
  // Merken, wohin "Zurueck" fuehrt (Suche, Tour, Termine ...) und wo man war
  state.returnScroll = window.scrollY;
  rememberRecent(id);
  history.pushState({ customerId: id, fromApp: true }, "", "?customer=" + encodeURIComponent(id));
  state.openCustomerId = id;
  state.customerPageScrolled = false;
  renderView();
  renderCustomerPage(meta);
}

// Zurueck von der Firmen-Seite: dorthin, wo man herkam (Suche, Tour ...),
// sonst zur Startseite (z. B. nach Aufruf ueber QR-Code).
function closeCustomerPage() {
  if (history.state && history.state.fromApp) {
    history.back();
    return;
  }
  navigate("home");
}

// Kurze Bestaetigung unten am Bildschirm ("Gespeichert: ...")
let toastTimer = null;
function toast(message) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 4500);
}

// ---------- Bildschirme (Startseite mit Kacheln + einzelne Bereiche) ----------

const VIEW_TITLES = {
  home: "",
  anrufen: "Anrufen",
  termine: "Meine Termine",
  terminlink: "Mein Buchungslink",
  suche: "Firma suchen",
  neu: "Neue Firma",
  tour: "Tour planen",
  zahlen: "Zahlen",
  drucken: "Kundenliste drucken",
  import: "Import & Dubletten",
  benutzer: "Benutzer",
  firma: "Firma",
};
const OWNER_VIEWS = ["import", "benutzer", "drucken"];

function currentView() {
  if (state.openCustomerId) return "firma";
  const h = location.hash.replace(/^#\/?/, "");
  if (!VIEW_TITLES.hasOwnProperty(h) || h === "firma") return "home";
  if (OWNER_VIEWS.includes(h) && state.role !== "owner") return "home";
  return h || "home";
}

function navigate(view) {
  const hash = view && view !== "home" ? "#/" + view : "#/";
  history.pushState({ view, fromApp: true }, "", location.pathname + hash);
  syncFromUrl();
}

function syncFromUrl() {
  state.openCustomerId = new URLSearchParams(location.search).get("customer") || null;
  renderView();
  refreshCustomerPage();
}

let lastRenderedView = null;
function renderView() {
  const view = currentView();
  // Ergebnisbereich: Tour oder gedruckte Kundenliste - je nachdem, was
  // zuletzt erzeugt wurde.
  if (els.resultsPanel) els.resultsPanel.dataset.view = state.resultsMode === "liste" ? "drucken" : "tour";
  document.querySelectorAll("[data-view]").forEach((el) => {
    el.classList.toggle("view-hidden", !el.dataset.view.split(" ").includes(view));
  });
  els.viewBar.classList.toggle("view-hidden", view === "home");
  document.body.dataset.screen = view;
  // Drucken: Admin ueberall; Kolleg:innen nur die Tour (und ihre Auswahl
  // unter "Firma suchen", siehe printSelection). Sonst druckt der Browser
  // nur einen Hinweis.
  if (state.user) document.body.classList.toggle("no-print", state.role !== "owner" && view !== "tour");
  els.viewTitle.textContent = VIEW_TITLES[view] || "";
  document.title = "G.B.V.M. GmbH – " + (VIEW_TITLES[view] || "Kunden & Termine");
  const backBtn = els.viewBar.querySelector(".back-home");
  if (backBtn) backBtn.textContent = view === "firma" ? "← Zurück" : "← Startseite";
  if (view !== lastRenderedView) {
    const cameBack = lastRenderedView === "firma" && typeof state.returnScroll === "number";
    window.scrollTo(0, cameBack ? state.returnScroll : 0);
    if (view === "benutzer") renderUsersList();
    if (view === "terminlink") renderTerminlinkView();
    if (view === "anrufen") onEnterCallView();
    if (view === "zahlen") {
      renderPresalesStats();
      renderApptStats();
    }
    if (view === "termine") onEnterApptView();
    if (view === "home") {
      refreshTileCount();
      document.getElementById("home-saying").textContent = randomSaying();
    }
    if (view === "suche") applySearchFiltersAndRender();
    if (view === "import") populateAssignSelects();
    if (view === "drucken") populatePrintListUsers();
    if (view === "tour" && map) setTimeout(() => map.invalidateSize(), 50);
    lastRenderedView = view;
  }
}

// Welche Kacheln jemand sieht, haengt an den Funktionen (Benutzer):
// Pre-Sales: Anrufen, Firma suchen, Neue Firma, Meine Zahlen.
// Werber/Makler: Termine, Suche, Neue Firma, Tour, Zahlen, Drucken.
// Admin: alles. Ohne Funktion: alles ausser Anrufen (wie bisher).
function visibleTiles() {
  const f = state.functions;
  if (state.role === "owner") return null; // alle
  const set = new Set(["suche", "neu", "zahlen", "handbuch", "terminlink"]);
  if (f.includes("presales")) set.add("anrufen");
  if (f.includes("werber") || f.includes("makler") || !f.length) {
    ["termine", "tour"].forEach((t) => set.add(t));
  }
  return set;
}

function renderHome() {
  const isOwner = state.role === "owner";
  document.querySelectorAll(".owner-only").forEach((el) => el.classList.toggle("hidden", !isOwner));
  const tiles = visibleTiles();
  document.querySelectorAll("#tile-grid [data-tile]").forEach((el) => {
    if (el.classList.contains("owner-only")) return;
    el.classList.toggle("hidden", Boolean(tiles) && !tiles.has(el.dataset.tile));
  });
  // Reine Pre-Sales-Kolleg:innen brauchen das Besuchs-Dashboard nicht
  const presalesOnly = !isOwner && state.functions.length > 0 && state.functions.every((x) => x === "presales");
  els.dashboardPanel.classList.toggle("hidden", presalesOnly);
  const first = friendlyFirstName(state.user.name);
  const hour = new Date().getHours();
  const hello = hour < 11 ? "Guten Morgen" : hour < 18 ? "Guten Tag" : "Guten Abend";
  els.homeGreeting.textContent = hello + (first ? ", " + first : "");
  const roles = state.functions.map(functionLabel);
  if (isOwner) roles.unshift("Admin");
  els.homeRoles.textContent = roles.length ? roles.join(" | ") : "G.B.V.M. GmbH";
  els.tileZahlenLabel.textContent = isOwner ? "Zahlen & Auswertung" : "Meine Zahlen";
  document.getElementById("home-saying").textContent = randomSaying();
  refreshTileCount();
  updateHandbookTile(isOwner);
}

// Kachel "Handbuch": fuehrt direkt zum Handbuch der eigenen Funktion.
// Admin oder mehrere Funktionen -> Uebersicht mit allen passenden.
const HANDBOOKS = { presales: "Pre-Sales", werber: "Werber", makler: "Makler" };
function updateHandbookTile(isOwner) {
  const el = document.getElementById("tile-handbuch");
  if (!el) return;
  const own = state.functions.filter((f) => HANDBOOKS[f]);
  const single = !isOwner && own.length === 1;
  el.setAttribute("href", single ? "handbuch/" + own[0] + ".html" : "handbuch/");
  document.getElementById("tile-handbuch-sub").textContent = single
    ? "Handbuch " + HANDBOOKS[own[0]] + " – Schritt für Schritt"
    : isOwner
      ? "Pre-Sales, Werber und Makler"
      : "Schritt für Schritt erklärt";
}

function refreshCustomerPage() {
  if (!state.openCustomerId) {
    els.deeplinkPanel.classList.add("hidden");
    return;
  }
  const id = state.openCustomerId;
  const meta = state.customers.find((c) => c.id === id) || state.allCustomers.find((c) => c.id === id);
  if (meta) {
    renderCustomerPage(meta);
    return;
  }
  findCustomerAnywhere(id).then((m) => {
    if (state.openCustomerId !== id) return;
    if (!m) {
      els.deeplinkPanel.classList.add("hidden");
      return;
    }
    renderCustomerPage(m);
  });
}

async function renderCustomerPage(meta) {
  if (canSeeFinancialsOf(meta) && meta.financials === undefined) {
    try {
      meta.financials = (await getFinancials(meta.id)) || null;
    } catch (e) {
      meta.financials = null; // Finanzkennzahlen optional - Fehler ignorieren
    }
  }

  els.deeplinkBody.innerHTML = "";
  const layout = document.createElement("div");
  layout.className = "firm-layout";
  els.deeplinkBody.appendChild(layout);

  // Kopf: Name, Adresse, Status + grosse Kontakt-Knoepfe
  const hero = document.createElement("section");
  hero.className = "firm-hero";
  const addrLine = [meta.strasse, [meta.plz, meta.ort].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  hero.innerHTML =
    '<div class="firm-hero-text"><h2>' + escapeHtml(meta.unternehmen) + "</h2>" +
    '<p class="firm-hero-address">' + escapeHtml(addrLine) + (meta.registerNr ? " · " + escapeHtml(meta.registerNr) : "") + "</p>" +
    firmStatusHtml(meta) + "</div>";
  const contact = document.createElement("div");
  contact.className = "firm-contact";
  const tel = telLink(meta.telefon);
  if (tel) {
    contact.insertAdjacentHTML("beforeend", '<a class="contact-btn contact-call" href="' + escapeHtml(tel) + '"><span class="contact-label">Anrufen</span><span class="contact-value">' + escapeHtml(meta.telefon) + "</span></a>");
  } else {
    contact.insertAdjacentHTML("beforeend", '<div class="contact-btn contact-missing"><span class="contact-label">Telefon</span><span class="contact-value">nicht hinterlegt</span></div>');
  }
  if (meta.email) {
    contact.insertAdjacentHTML("beforeend", '<a class="contact-btn contact-mail" href="mailto:' + escapeHtml(meta.email) + '"><span class="contact-label">E-Mail schreiben</span><span class="contact-value">' + escapeHtml(meta.email) + "</span></a>");
  }
  if (meta.website) {
    const url = /^https?:/i.test(meta.website) ? meta.website : "https://" + meta.website;
    contact.insertAdjacentHTML("beforeend", '<a class="contact-btn contact-web" target="_blank" rel="noopener" href="' + escapeHtml(url) + '"><span class="contact-label">Website</span><span class="contact-value">' + escapeHtml(meta.website.replace(/^https?:\/\//i, "")) + "</span></a>");
  }
  if (addrLine) {
    contact.insertAdjacentHTML("beforeend", '<a class="contact-btn contact-route" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(addrLine) + '"><span class="contact-label">Route</span><span class="contact-value">Google Maps</span></a>');
  }
  hero.appendChild(contact);
  layout.appendChild(hero);

  // Aktionen als grosse Kacheln
  const actions = document.createElement("section");
  actions.className = "firm-actions";
  layout.appendChild(actions);

  const colLeft = document.createElement("div");
  colLeft.className = "firm-col";
  const colRight = document.createElement("div");
  colRight.className = "firm-col";
  layout.appendChild(colLeft);
  layout.appendChild(colRight);

  const card = (title, content) => {
    const c = document.createElement("section");
    c.className = "firm-card";
    if (title) {
      const h = document.createElement("h3");
      h.textContent = title;
      c.appendChild(h);
    }
    if (content) c.appendChild(content);
    return c;
  };

  // Firmendaten (Geschaeftsfuehrer, Kennzahlen, Pensionsrueckstellungen)
  const detailsDiv = document.createElement("div");
  detailsDiv.className = "firm-details";
  detailsDiv.innerHTML = buildCustomerDetailsHtml(meta);
  const hasPensionAmount = meta.financials && typeof meta.financials.pensionsrueckstellungenEur === "number";
  if (state.role === "owner" && !hasPensionAmount) detailsDiv.appendChild(buildPensionToggle(meta));
  if (canSeeFinancialsOf(meta) && !meta.financials) {
    detailsDiv.insertAdjacentHTML("beforeend", '<p class="hint">Keine Umsatz-/Bilanzdaten vorhanden.</p>');
  }
  colLeft.appendChild(card("Firmendaten", detailsDiv));

  const contactsSection = buildContactsSection(meta);
  colLeft.appendChild(card(null, contactsSection));
  detailsDiv.appendChild(buildTagsSection(meta));

  const todoSection = buildTodoSection(meta);
  const todoCard = card("ToDo / Wiedervorlage", todoSection);
  colRight.appendChild(todoCard);

  const visitControls = buildVisitControls(meta);
  const visitCard = card("Besuche", visitControls);
  colRight.appendChild(visitCard);

  const activityHolder = document.createElement("div");
  colRight.insertBefore(activityHolder, todoCard);
  buildFirmActivitySection(meta).then((box) => {
    activityHolder.replaceWith(card(null, box));
  });

  const tile = (label, sub, onClick, cls) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "action-tile " + (cls || "");
    b.innerHTML = '<span class="action-label">' + escapeHtml(label) + '</span><span class="action-sub">' + escapeHtml(sub) + "</span>";
    b.addEventListener("click", onClick);
    actions.appendChild(b);
  };
  const reveal = (section, el) => {
    if (el && el.classList.contains("hidden")) el.classList.remove("hidden");
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  tile("Telefonat eintragen", "Ergebnis, Wiedervorlage oder Termin", () => callFirm(meta), "primary-tile");
  tile("Buchungslink senden", "Kunde bucht selbst bei Calendly – per E-Mail, WhatsApp, SMS, QR", () => openSendDialog(meta));
  tile("Besuchsbericht", "Besuch eintragen", () => {
    const form = visitControls.querySelector(".visit-form");
    reveal(visitCard, form);
  });
  tile("ToDo / Wiedervorlage", meta.openTodo && meta.openTodo.text ? "Offen: " + meta.openTodo.text : "Neu anlegen", () => {
    const openBtn = Array.from(todoSection.querySelectorAll("button")).find((x) => /hinzufügen|ändern/i.test(x.textContent));
    if (openBtn) openBtn.click();
    reveal(todoCard);
  });
  const iExcluded = (meta.excludedBy || []).includes(state.user.uid);
  tile(iExcluded ? "Wieder aufnehmen" : "Für mich abwählen", iExcluded ? "Firma wieder in deine Listen" : "z. B. zu groß – Daten bleiben erhalten", async () => {
    if (iExcluded) {
      await restoreFirms([meta.id], state.user.uid);
      toast("„" + meta.unternehmen + "“ wieder aufgenommen.");
    } else {
      openExcludeDialog([meta]);
    }
  });
  tile("Ansprechpartner", "Hinzufügen oder ansehen", () => {
    const input = contactsSection.querySelector("input");
    reveal(contactsSection);
    if (input) setTimeout(() => input.focus(), 400);
  });

  const historyBox = document.createElement("div");
  historyBox.className = "visit-history-full";
  historyBox.textContent = "Lade Verlauf …";
  visitCard.appendChild(historyBox);

  els.deeplinkPanel.classList.remove("hidden");
  if (!state.customerPageScrolled) {
    state.customerPageScrolled = true;
    window.scrollTo(0, 0);
  }

  try {
    const visits = await getVisits(meta.id);
    renderVisitHistoryFull(historyBox, meta, visits);
  } catch (err) {
    historyBox.textContent = "Fehler beim Laden des Verlaufs: " + err.message;
  }
}

function formatPlainDateTime(s) {
  if (!s) return "";
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleDateString("de-DE") + " " + d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

// Fuer reine Datums-Strings ("YYYY-MM-DD", z.B. todoDueDate) - baut das
// Datum aus den Teilen statt ueber new Date(s), damit es unabhaengig von
// der Zeitzone des Browsers immer der eingegebene Tag bleibt.
function formatPlainDate(s) {
  if (!s) return "";
  const parts = String(s).split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return s;
  const [y, m, d] = parts;
  return new Date(y, m - 1, d).toLocaleDateString("de-DE");
}

function renderVisitHistoryFull(container, meta, visits) {
  container.innerHTML = "";
  const heading = document.createElement("h3");
  heading.textContent = "Besuche & Termine";
  container.appendChild(heading);

  if (!visits.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Noch keine Besuche eingetragen.";
    container.appendChild(p);
    return;
  }

  const ul = document.createElement("ul");
  ul.className = "visit-history-list";
  visits.forEach((v) => {
    const li = document.createElement("li");
    const parts = [formatDate(v.visitedAt)];
    if (v.confirmedByCustomer) parts.push("✓ vom Kunden bestätigt");
    parts.push("– " + (v.byName || "?"));
    if (v.visitedWith) parts.push("(mit " + v.visitedWith + ")");
    if (v.note) parts.push(": " + v.note);
    const line = document.createElement("div");
    line.textContent = parts.join(" ");
    li.appendChild(line);

    if (v.todoText) {
      const todoLine = document.createElement("div");
      todoLine.className = "visit-todo-line" + (v.todoDone ? " done" : "");
      todoLine.textContent =
        (v.todoDone ? "✓ ToDo erledigt: " : "ToDo offen: ") + v.todoText + (v.todoDueDate ? " (Wiedervorlage " + formatPlainDate(v.todoDueDate) + ")" : "");
      li.appendChild(todoLine);
    }

    const badgesDiv = document.createElement("div");
    badgesDiv.className = "visit-badges";

    if (v.membershipSigned) {
      const span = document.createElement("span");
      span.className = "visit-badge-item";
      if (v.membershipCancelled) {
        span.classList.add("cancelled");
        span.textContent = "Mitgliedschaft storniert";
      } else {
        span.textContent = "Mitgliedschaft abgeschlossen";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "cancel-link";
        cancelBtn.textContent = "Stornieren";
        cancelBtn.addEventListener("click", () => openCancelOverlay(meta, v, "membership"));
        span.appendChild(cancelBtn);
      }
      badgesDiv.appendChild(span);
    }

    if (v.consultationRequested) {
      const span = document.createElement("span");
      span.className = "visit-badge-item";
      if (v.consultationCancelled) {
        span.classList.add("cancelled");
        span.textContent = "Beratungstermin storniert";
      } else {
        span.textContent = "Beratungstermin vereinbart" + (v.consultationAt ? " für " + formatPlainDateTime(v.consultationAt) : "");
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "cancel-link";
        cancelBtn.textContent = "Stornieren";
        cancelBtn.addEventListener("click", () => openCancelOverlay(meta, v, "consultation"));
        span.appendChild(cancelBtn);
      }
      badgesDiv.appendChild(span);
    }

    if (v.provisionAmount) {
      const span = document.createElement("span");
      span.className = "visit-badge-item";
      span.textContent = "Kennzahl: " + formatEuroPrecise(v.provisionAmount);
      badgesDiv.appendChild(span);
    }

    if (badgesDiv.children.length) li.appendChild(badgesDiv);
    ul.appendChild(li);
  });
  container.appendChild(ul);
}

// ---------- Aufnahme/Beratungstermin stornieren (Provisionskorrektur) ----------

function openCancelOverlay(meta, visit, field) {
  const membershipActive = visit.membershipSigned && !visit.membershipCancelled;
  const consultationActive = visit.consultationRequested && !visit.consultationCancelled;
  let newAmount;
  if (field === "membership") {
    newAmount = consultationActive ? CONSULT_NO_AMOUNT : 0;
  } else {
    newAmount = membershipActive ? MEMBERSHIP_DEFAULT_AMOUNT : 0;
  }
  state.pendingCancel = { customerId: meta.id, visitId: visit.id, field };
  els.cancelLabel.textContent = field === "membership" ? "Mitgliedschaft stornieren bei" : "Beratungstermin stornieren bei";
  els.cancelCompany.textContent = meta.unternehmen;
  els.cancelAmount.value = newAmount;
  els.cancelOverlay.classList.remove("hidden");
}

function closeCancelOverlay() {
  state.pendingCancel = null;
  els.cancelOverlay.classList.add("hidden");
}

async function onCancelConfirmClick() {
  if (!state.pendingCancel) return;
  const { customerId, visitId, field } = state.pendingCancel;
  const newAmount = parseFloat(String(els.cancelAmount.value).replace(",", ".")) || 0;
  els.cancelConfirmBtn.disabled = true;
  try {
    await cancelVisitOutcome(customerId, visitId, field, newAmount);
    closeCancelOverlay();
    refreshDashboard();
  } catch (err) {
    alert("Konnte Stornierung nicht speichern: " + err.message);
  } finally {
    els.cancelConfirmBtn.disabled = false;
  }
}

// Offenes ToDo (Wiedervorlage) auf der Kundenseite - Info kommt aus der
// Spiegelung meta.openTodo (siehe addVisit in data-store.js), daher ohne
// zusaetzlichen Firestore-Zugriff. Laesst sich hier auch unabhaengig von
// einem Besuch neu setzen/ändern (setOpenTodo) - nicht nur beim Eintragen
// eines Besuchs. "erledigt" räumt das ToDo per completeTodo() ab; die
// Kundenliste ist live abonniert, die Seite baut sich danach automatisch
// neu auf (siehe subscribeToCustomers).
function buildTodoSection(meta) {
  const wrap = document.createElement("div");
  wrap.className = "todo-section";

  const display = document.createElement("div");
  display.className = "todo-display";
  wrap.appendChild(display);

  const form = document.createElement("div");
  form.className = "todo-edit-form hidden";
  const todoField = buildLabeledField("ToDo", "text", "z. B. Unterlagen nachreichen");
  const dueField = buildLabeledField("Wiedervorlage am", "date");
  form.appendChild(todoField.wrap);
  form.appendChild(dueField.wrap);
  const formActions = document.createElement("div");
  formActions.className = "visit-form-actions";
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "secondary small";
  saveBtn.textContent = "Speichern";
  formActions.appendChild(saveBtn);
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "link-btn";
  cancelBtn.textContent = "Abbrechen";
  formActions.appendChild(cancelBtn);
  form.appendChild(formActions);
  wrap.appendChild(form);

  function openForm() {
    todoField.input.value = meta.openTodo ? meta.openTodo.text : "";
    dueField.input.value = (meta.openTodo && meta.openTodo.dueDate) || "";
    form.classList.remove("hidden");
    todoField.input.focus();
  }

  function renderDisplay() {
    display.innerHTML = "";
    form.classList.add("hidden");
    if (meta.openTodo && meta.openTodo.text) {
      const text = document.createElement("span");
      text.className = "todo-text";
      text.textContent = "ToDo" + (meta.openTodo.dueDate ? " (Wiedervorlage " + formatPlainDate(meta.openTodo.dueDate) + ")" : "") + ": " + meta.openTodo.text;
      display.appendChild(text);

      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "link-btn";
      doneBtn.textContent = "✓ erledigt";
      doneBtn.addEventListener("click", async () => {
        doneBtn.disabled = true;
        try {
          await completeTodo(meta.id, meta.openTodo.visitId || null);
        } catch (err) {
          alert("Konnte ToDo nicht als erledigt markieren: " + err.message);
          doneBtn.disabled = false;
        }
      });
      display.appendChild(doneBtn);

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "link-btn";
      editBtn.textContent = "ändern";
      editBtn.addEventListener("click", openForm);
      display.appendChild(editBtn);
    } else {
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "link-btn";
      addBtn.textContent = "+ ToDo hinzufügen";
      addBtn.addEventListener("click", openForm);
      display.appendChild(addBtn);
    }
  }

  saveBtn.addEventListener("click", async () => {
    const text = todoField.input.value.trim();
    if (!text) {
      todoField.input.focus();
      return;
    }
    saveBtn.disabled = true;
    try {
      const dueDate = dueField.input.value || null;
      await setOpenTodo(meta.id, { text, dueDate });
      meta.openTodo = { text, dueDate, visitId: null };
      renderDisplay();
    } catch (err) {
      alert("Konnte ToDo nicht speichern: " + err.message);
    } finally {
      saveBtn.disabled = false;
    }
  });

  cancelBtn.addEventListener("click", () => form.classList.add("hidden"));

  renderDisplay();
  return wrap;
}

function buildContactsSection(meta) {
  const wrap = document.createElement("div");
  wrap.className = "contacts-section";
  const heading = document.createElement("h3");
  heading.textContent = "Ansprechpartner";
  wrap.appendChild(heading);

  const list = document.createElement("ul");
  list.className = "contacts-list";

  const fixed = [];
  if (meta.inhaber) fixed.push(meta.inhaber + " (Inhaber)");
  [meta.vertreter1, meta.vertreter2, meta.vertreter3].filter(Boolean).forEach((v) => fixed.push(v + " (Geschäftsführer)"));
  fixed.forEach((label) => {
    const li = document.createElement("li");
    li.textContent = label;
    list.appendChild(li);
  });

  const extra = Array.isArray(meta.contacts) ? meta.contacts : [];
  extra.forEach((c, idx) => {
    const li = document.createElement("li");
    const labelSpan = document.createElement("span");
    labelSpan.textContent = [c.name, c.rolle, c.telefon].filter(Boolean).join(" · ");
    li.appendChild(labelSpan);
    const removeBtn = document.createElement("span");
    removeBtn.className = "tag-remove";
    removeBtn.textContent = "×";
    removeBtn.title = "Ansprechpartner entfernen";
    removeBtn.addEventListener("click", async () => {
      try {
        await removeContact(meta.id, idx);
      } catch (err) {
        alert("Konnte Ansprechpartner nicht entfernen: " + err.message);
      }
    });
    li.appendChild(removeBtn);
    list.appendChild(li);
  });

  if (!fixed.length && !extra.length) {
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = "Noch kein Ansprechpartner hinterlegt.";
    list.appendChild(li);
  }
  wrap.appendChild(list);

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "link-btn";
  toggleBtn.textContent = "+ Ansprechpartner hinzufügen";
  wrap.appendChild(toggleBtn);

  const form = document.createElement("div");
  form.className = "contact-add-form hidden";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.placeholder = "Name *";
  const roleInput = document.createElement("input");
  roleInput.type = "text";
  roleInput.placeholder = "Rolle (optional)";
  const phoneInput = document.createElement("input");
  phoneInput.type = "text";
  phoneInput.placeholder = "Telefon (optional)";
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "secondary small";
  saveBtn.textContent = "Speichern";
  form.appendChild(nameInput);
  form.appendChild(roleInput);
  form.appendChild(phoneInput);
  form.appendChild(saveBtn);
  wrap.appendChild(form);

  toggleBtn.addEventListener("click", () => form.classList.toggle("hidden"));
  saveBtn.addEventListener("click", async () => {
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      return;
    }
    saveBtn.disabled = true;
    try {
      await addContact(meta.id, { name, rolle: roleInput.value.trim(), telefon: phoneInput.value.trim() });
      nameInput.value = "";
      roleInput.value = "";
      phoneInput.value = "";
      form.classList.add("hidden");
    } catch (err) {
      alert("Konnte Ansprechpartner nicht speichern: " + err.message);
    } finally {
      saveBtn.disabled = false;
    }
  });

  return wrap;
}

// Finanzkennzahlen: "owner" bei allen Firmen, Personen mit
// financialsAccess nur bei eigenen Firmen (wie in firestore.rules).
function canSeeFinancialsOf(meta) {
  if (state.role === "owner") return true;
  return state.canSeeFinancials && meta && (meta.ownerUid === state.user.uid || (meta.poolUids || []).includes(state.user.uid));
}

// ---------- Benutzer (nur "owner"): Name und Funktionen ----------

async function renderUsersList() {
  els.usersList.innerHTML = "";
  els.usersStatus.textContent = "Lade Benutzer …";
  let users = [];
  try {
    users = await listUsers();
  } catch (err) {
    els.usersStatus.textContent = "Fehler beim Laden: " + err.message;
    return;
  }
  els.usersStatus.textContent = "";
  users.sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || "", "de"));
  users.forEach((u) => els.usersList.appendChild(buildUserCard(u)));
}

function buildUserCard(u) {
  const card = document.createElement("div");
  card.className = "user-card";

  const head = document.createElement("div");
  head.className = "user-card-head";
  head.textContent = (u.email || u.uid) + (u.role === "owner" ? " · Admin" : "");
  card.appendChild(head);

  const nameLabel = document.createElement("label");
  nameLabel.className = "user-card-label";
  nameLabel.textContent = "Name";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.value = u.name && u.name !== u.email ? u.name : "";
  nameInput.placeholder = "Vor- und Nachname";
  nameLabel.appendChild(nameInput);
  card.appendChild(nameLabel);

  const fnWrap = document.createElement("div");
  fnWrap.className = "user-card-functions";
  const current = normalizeFunctions(u.functions);
  const boxes = FUNCTIONS.map((f) => {
    const lbl = document.createElement("label");
    lbl.className = "big-check";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = f.key;
    cb.checked = current.includes(f.key);
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(" " + f.label));
    fnWrap.appendChild(lbl);
    return cb;
  });
  card.appendChild(fnWrap);

  const finLbl = document.createElement("label");
  finLbl.className = "big-check fin-check";
  const finCb = document.createElement("input");
  finCb.type = "checkbox";
  finCb.checked = Boolean(u.financialsAccess);
  finLbl.appendChild(finCb);
  finLbl.appendChild(document.createTextNode(" Darf Kennzahlen sehen (Umsatz, Bilanz, Liquidität …) – bei Maklern immer"));
  if (u.role === "owner") finLbl.classList.add("hidden");
  card.appendChild(finLbl);

  // Buchungslink (Calendly): Kennung je Person; beim Admin zusaetzlich der
  // Calendly-Link, ueber den alle Termine gebucht werden.
  let calInput = null;
  if (u.role === "owner") {
    const calLabel = document.createElement("label");
    calLabel.className = "user-card-label";
    calLabel.textContent = "Calendly-Link (alle Buchungslinks zeigen hierauf)";
    calInput = document.createElement("input");
    calInput.type = "url";
    calInput.value = u.calendlyUrl || "";
    calInput.placeholder = "https://calendly.com/dein-name/termin";
    calLabel.appendChild(calInput);
    card.appendChild(calLabel);
  }
  const utmLabel = document.createElement("label");
  utmLabel.className = "user-card-label";
  utmLabel.textContent = "Kennung im Buchungslink (utm_source)";
  const utmInput = document.createElement("input");
  utmInput.type = "text";
  utmInput.value = u.utmSource || "";
  utmInput.placeholder = partnerSource({ ...u, utmSource: "" }) + " (automatisch aus dem Namen)";
  utmLabel.appendChild(utmInput);
  card.appendChild(utmLabel);

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "primary";
  saveBtn.textContent = "Speichern";
  const status = document.createElement("p");
  status.className = "hint";
  saveBtn.addEventListener("click", async () => {
    const name = nameInput.value.trim();
    if (!name) {
      status.textContent = "Bitte einen Namen eintragen.";
      return;
    }
    if (calInput && calInput.value.trim() && !isCalendlyUrl(calInput.value)) {
      status.textContent = "Der Calendly-Link muss mit https://calendly.com/ beginnen.";
      return;
    }
    saveBtn.disabled = true;
    status.textContent = "Speichere …";
    try {
      const functions = boxes.filter((b) => b.checked).map((b) => b.value);
      const extra = { utmSource: utmInput.value.trim() };
      if (calInput) extra.calendlyUrl = calInput.value.trim();
      await updateUserProfile(u.uid, { name, functions, financialsAccess: finCb.checked, ...extra });
      Object.assign(u, extra);
      resetCalendlyCache();
      u.name = name;
      u.functions = functions;
      status.textContent = "Gespeichert: " + name + (functions.length ? " – " + functions.map(functionLabel).join(", ") : " – keine Funktion");
      if (u.uid === state.user.uid) {
        state.user.name = name;
        state.functions = normalizeFunctions(functions);
      }
    } catch (err) {
      status.textContent = "Fehler: " + err.message;
    } finally {
      saveBtn.disabled = false;
    }
  });
  card.appendChild(saveBtn);
  card.appendChild(status);
  return card;
}

// ---------- Provisionen für ältere Einträge nachtragen (Dashboard) ----------

async function onBackfillProvisionsClick() {
  els.backfillProvisionsBtn.disabled = true;
  els.backfillProvisionsStatus.textContent = "Prüfe bestehende Einträge …";
  try {
    const result = await backfillMissingProvisions(dashboardCustomers(), (done, total) => {
      els.backfillProvisionsStatus.textContent = `Prüfe … ${done}/${total}`;
    });
    els.backfillProvisionsStatus.textContent =
      result.checked === 0
        ? "Keine älteren Einträge gefunden."
        : `Fertig: ${result.updated} von ${result.checked} Kunden ergänzt.`;
  } catch (err) {
    els.backfillProvisionsStatus.textContent = "Fehler: " + err.message;
  } finally {
    els.backfillProvisionsBtn.disabled = false;
  }
}

// ---------- Nachtraeglicher Tag-Backfill (Kunden Import) ----------

async function onBackfillClick() {
  els.backfillBtn.disabled = true;
  els.backfillStatus.textContent = "Prüfe bestehende Kunden …";
  try {
    const result = await backfillSourceTag("northdata", "North Data", (done, total) => {
      els.backfillStatus.textContent = `Trage nach … ${done}/${total}`;
    });
    els.backfillStatus.textContent = `Fertig: ${result.updated} Kunden ergänzt (${result.alreadyTagged} hatten den Tag schon).`;
  } catch (err) {
    els.backfillStatus.textContent = "Fehler: " + err.message;
  } finally {
    els.backfillBtn.disabled = false;
  }
}

// ---------- Komplette Kundenliste einer Person ausdrucken ----------
//
// Fuer Kollegen, die die App nicht selbst nutzen koennen: liefert eine
// druckbare Liste ALLER Kunden dieser Person, sortiert nach Ort/PLZ/
// Straße statt einer optimierten Route (keine Geokodierung/Karte noetig,
// nutzt aber sonst dieselbe Kartendarstellung wie die Tourenplanung
// inkl. QR-Code). Enthaelt bewusst keine Finanzkennzahlen, auch wenn
// "owner" die Liste erstellt - die Zielgruppe ist die/der Kollege/Kollegin.
async function onPrintListClick() {
  const targetUid = els.printListUser.value;
  if (!targetUid) {
    els.printListStatus.textContent = "Bitte eine Person auswählen.";
    return;
  }
  els.printListBtn.disabled = true;
  els.printListStatus.textContent = "Lade Kundenliste …";
  try {
    const customers = await getCustomersForOwner(targetUid);
    if (!customers.length) {
      els.printListStatus.textContent = "Diese Person hat noch keine Kunden.";
      return;
    }
    customers.sort((a, b) => {
      const ort = (a.ort || "").localeCompare(b.ort || "", "de");
      if (ort) return ort;
      const plz = (a.plz || "").localeCompare(b.plz || "", "de");
      if (plz) return plz;
      return (a.strasse || "").localeCompare(b.strasse || "", "de");
    });
    const opt = els.printListUser.options[els.printListUser.selectedIndex];
    const label = targetUid === state.user.uid ? state.user.name || state.user.email : opt.textContent;
    renderCustomerListForPrint(customers, label);
    els.printListStatus.textContent = `Fertig: ${customers.length} Firmen. Unten auf „Drucken / PDF“ tippen und im Druckfenster „Als PDF speichern“ wählen.`;
  } catch (err) {
    els.printListStatus.textContent = "Fehler: " + err.message;
  } finally {
    els.printListBtn.disabled = false;
  }
}

function renderCustomerListForPrint(customers, label) {
  state.resultsMode = "liste";
  renderView();
  els.resultsPanel.classList.remove("hidden");
  els.mapDiv.classList.add("hidden");
  els.mapsLinksToggle.classList.add("hidden");
  els.mapsLinks.classList.add("hidden");
  els.resultsTitle.textContent = "Kundenliste " + label + ": " + customers.length + " Kunden (nach Ort, PLZ, Straße)";

  els.stopList.innerHTML = "";
  customers.forEach((meta, i) => {
    const li = document.createElement("li");
    const idxSpan = document.createElement("span");
    idxSpan.className = "stop-index" + (meta.lastVisitedAt ? " visited" : "");
    idxSpan.textContent = String(i + 1);
    li.appendChild(idxSpan);

    const body = document.createElement("div");
    body.className = "stop-body";
    body.innerHTML = buildCustomerDetailsHtml(meta);
    body.appendChild(buildTagsSection(meta));
    body.appendChild(buildVisitControls(meta));
    body.appendChild(buildCustomerQrCode(meta));
    li.appendChild(body);

    els.stopList.appendChild(li);
  });

  els.unresolved.classList.add("hidden");
  els.resultsPanel.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------- Kunde hinzufügen ----------

function populateTagCheckboxes() {
  els.ncTagsOptions.innerHTML = "";
  TAG_OPTIONS.forEach((tag) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = tag;
    if (tag === "Akquise") {
      input.checked = true;
      input.defaultChecked = true;
      input.disabled = true;
    }
    label.appendChild(input);
    label.appendChild(document.createTextNode(tag));
    els.ncTagsOptions.appendChild(label);
  });
}

function selectedTagCheckboxes(container) {
  return Array.from(container.querySelectorAll("input[type=checkbox]:checked")).map((c) => c.value);
}

function readAddCustomerFields() {
  return {
    unternehmen: document.getElementById("nc-unternehmen").value.trim(),
    strasse: document.getElementById("nc-strasse").value.trim(),
    plz: document.getElementById("nc-plz").value.trim(),
    ort: document.getElementById("nc-ort").value.trim(),
    inhaber: document.getElementById("nc-inhaber").value.trim(),
    telefon: document.getElementById("nc-telefon").value.trim(),
    email: document.getElementById("nc-email").value.trim(),
    website: document.getElementById("nc-website").value.trim(),
    tags: selectedTagCheckboxes(els.ncTagsOptions),
  };
}

// ---------- Dublettenschutz: Index aller Firmen ----------

// Alle Firmen (nicht nur die eigenen) fuer den Abgleich. Ist "Alle Firmen
// anzeigen" an, ist die Live-Liste schon vollstaendig; sonst einmal laden
// und 2 Minuten zwischenspeichern.
async function getDedupIndex(force) {
  if (state.scopeAll || state.role !== "owner") return buildIndex((state.allCustomers.length ? state.allCustomers : state.customers).slice());
  const fresh = state.dedupIndex && Date.now() - state.dedupIndex.loadedAt < 120000;
  if (!force && fresh) return state.dedupIndex.index;
  const firms = await getAllCustomers();
  const index = buildIndex(firms);
  state.dedupIndex = { index, loadedAt: Date.now() };
  return index;
}

function invalidateDedupIndex() {
  state.dedupIndex = null;
}

function firmShortLine(f) {
  const place = [f.plz, f.ort].filter(Boolean).join(" ");
  return [f.strasse, place].filter(Boolean).join(", ") + (f.telefon ? " · Tel. " + f.telefon : "");
}

function ownerNameOf(uid) {
  if (!uid) return "";
  if (state.user && uid === state.user.uid) return "dir";
  const u = (state.usersCache || []).find((x) => x.uid === uid);
  return u ? u.name || u.email : "";
}

async function ensureUsersCache() {
  if (state.usersCache) return state.usersCache;
  try {
    state.usersCache = await listUsers();
  } catch (err) {
    state.usersCache = [];
  }
  return state.usersCache;
}

let liveDupeTimer = null;
function scheduleLiveDupeCheck() {
  clearTimeout(liveDupeTimer);
  state.pendingAdd = null;
  liveDupeTimer = setTimeout(runLiveDupeCheck, 500);
}

async function runLiveDupeCheck() {
  const fields = readAddCustomerFields();
  if (!fields.unternehmen && !fields.telefon) {
    els.addCustomerDupe.classList.add("hidden");
    return;
  }
  try {
    const [index] = await Promise.all([getDedupIndex(false), ensureUsersCache()]);
    const matches = findMatches(fields, index);
    if (matches.level === "none") {
      const foreign = await foreignDuplicate(fields);
      if (foreign) {
        renderForeignDupe(foreign, false);
        return;
      }
    }
    renderDupeBox(matches, false);
  } catch (err) {
    console.error(err);
  }
}

// Zeigt im Formular "Neue Firma" an, ob es die Firma schon gibt.
// decide=true: beim Speichern - mit Knoepfen zur Entscheidung.
function renderDupeBox(matches, decide) {
  const box = els.addCustomerDupe;
  box.innerHTML = "";
  if (matches.level === "none") {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");
  box.classList.toggle("sure", matches.level === "sure");

  const title = document.createElement("p");
  title.className = "dupe-title";
  title.textContent =
    matches.level === "sure" ? "Diese Firma gibt es schon:" : "Gibt es diese Firma vielleicht schon?";
  box.appendChild(title);

  const list = matches.level === "sure" ? matches.sure : matches.maybe;
  list.slice(0, 5).forEach(({ firm, reasons }) => {
    const item = document.createElement("div");
    item.className = "dupe-item";
    const owner = ownerNameOf(firm.ownerUid);
    item.innerHTML =
      "<strong>" + escapeHtml(firm.unternehmen) + "</strong><br>" +
      escapeHtml(firmShortLine(firm)) +
      (owner ? "<br>angelegt von " + escapeHtml(owner) : "") +
      '<br><span class="dupe-reason">' + escapeHtml(reasons.join(", ")) + "</span>";
    const btnRow = document.createElement("div");
    btnRow.className = "dupe-actions";
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "secondary";
    openBtn.dataset.action = "open";
    openBtn.dataset.id = firm.id;
    openBtn.textContent = "Firma öffnen";
    btnRow.appendChild(openBtn);
    if (decide) {
      const mergeBtn = document.createElement("button");
      mergeBtn.type = "button";
      mergeBtn.className = "primary";
      mergeBtn.dataset.action = "merge";
      mergeBtn.dataset.id = firm.id;
      mergeBtn.textContent = matches.level === "sure" ? "Fehlende Angaben dort ergänzen" : "Ja, dieselbe – dort ergänzen";
      btnRow.appendChild(mergeBtn);
    }
    item.appendChild(btnRow);
    box.appendChild(item);
  });

  if (decide && matches.level === "maybe") {
    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "secondary";
    newBtn.dataset.action = "new";
    newBtn.textContent = "Nein, andere Firma – neu anlegen";
    box.appendChild(newBtn);
  }
}

async function onDupeBoxClick(ev) {
  const btn = ev.target.closest("button[data-action]");
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === "open") {
    openCustomerPage(btn.dataset.id);
    return;
  }
  const pending = state.pendingAdd;
  if (!pending) {
    els.addCustomerStatus.textContent = "Bitte zuerst auf „Kunde speichern“ tippen.";
    return;
  }
  btn.disabled = true;
  try {
    if (action === "merge") {
      const entry = [...pending.matches.sure, ...pending.matches.maybe].find((m) => m.firm.id === btn.dataset.id);
      const changed = await mergeIntoCustomer(entry.firm, pending.fields);
      finishAddCustomer(
        changed.length
          ? "Vorhandene Firma ergänzt (" + changed.join(", ") + ")."
          : "Die vorhandene Firma hatte schon alle Angaben – nichts geändert."
      );
    } else if (action === "new") {
      await addCustomer(pending.fields, state.user.uid);
      finishAddCustomer("Neue Firma gespeichert.");
    }
  } catch (err) {
    els.addCustomerStatus.textContent = "Fehler: " + err.message;
    btn.disabled = false;
  }
}

function finishAddCustomer(message) {
  state.pendingAdd = null;
  invalidateDedupIndex();
  els.addCustomerForm.reset();
  els.addCustomerDupe.classList.add("hidden");
  els.addCustomerDupe.innerHTML = "";
  els.addCustomerStatus.textContent = message;
  setTimeout(() => (els.addCustomerStatus.textContent = ""), 5000);
}

// Kolleg:innen sehen fremde Firmen nicht. Ob es eine Firma schon bei
// jemand anderem gibt, verraten nur die Dubletten-Schluessel (firmKeys).
// Sicher gleich (Registernummer, Name + PLZ, Name + Ort) -> nicht anlegen.
// Nur gleiche Telefonnummer -> Hinweis, Anlegen bleibt moeglich.
async function foreignDuplicate(fields) {
  if (state.role === "owner") return null;
  const keys = buildDedupKeys(fields);
  const own = new Set((state.allCustomers.length ? state.allCustomers : state.customers).map((c) => c.id));
  const hits = (await lookupFirmKeys(keys)).filter((h) => !own.has(h.customerId));
  if (!hits.length) return null;
  const hard = hits.some((h) => !h.key.startsWith("tel:"));
  return { hard, hits };
}

function renderForeignDupe(result, decide) {
  const box = els.addCustomerDupe;
  box.innerHTML = "";
  box.classList.remove("hidden");
  box.classList.toggle("sure", result.hard);
  const p = document.createElement("p");
  p.className = "dupe-title";
  p.textContent = result.hard
    ? "Diese Firma ist bereits im System – sie wird von einer Kollegin / einem Kollegen betreut."
    : "Eine andere Firma im System hat dieselbe Telefonnummer.";
  box.appendChild(p);
  const hint = document.createElement("p");
  hint.textContent = result.hard
    ? "Bitte nicht neu anlegen. Wenn du sie betreuen sollst, gib dem Admin Bescheid – er kann sie dir zuordnen."
    : "Bitte prüfen, ob es wirklich eine andere Firma ist (z. B. gemeinsames Büro).";
  box.appendChild(hint);
  if (decide && !result.hard) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "secondary";
    b.dataset.action = "new";
    b.textContent = "Ist eine andere Firma – trotzdem anlegen";
    box.appendChild(b);
  }
}

async function onAddCustomerSubmit(ev) {
  ev.preventDefault();
  const fields = readAddCustomerFields();
  if (!fields.unternehmen || !fields.strasse || !fields.plz || !fields.ort || !fields.inhaber) {
    els.addCustomerStatus.textContent =
      "Bitte Unternehmen, Ansprechpartner, Straße, PLZ und Ort angeben (sonst funktioniert die Routenberechnung nicht).";
    return;
  }
  els.addCustomerStatus.textContent = "Prüfe, ob es die Firma schon gibt …";
  try {
    const [index] = await Promise.all([getDedupIndex(true), ensureUsersCache()]);
    const matches = findMatches(fields, index);
    if (matches.level !== "none") {
      state.pendingAdd = { fields, matches };
      renderDupeBox(matches, true);
      els.addCustomerStatus.textContent =
        matches.level === "sure"
          ? "Nicht gespeichert – diese Firma gibt es schon. Bitte die vorhandene ergänzen."
          : "Bitte entscheiden: dieselbe Firma oder eine andere?";
      els.addCustomerDupe.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const foreign = await foreignDuplicate(fields);
    if (foreign) {
      state.pendingAdd = { fields, matches: { sure: [], maybe: [] } };
      renderForeignDupe(foreign, true);
      els.addCustomerStatus.textContent = foreign.hard
        ? "Nicht gespeichert – diese Firma gibt es schon."
        : "Bitte prüfen: gleiche Telefonnummer wie eine andere Firma.";
      els.addCustomerDupe.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    els.addCustomerStatus.textContent = "Speichere …";
    await addCustomer(fields, state.user.uid);
    finishAddCustomer("Gespeichert.");
  } catch (err) {
    els.addCustomerStatus.textContent = "Fehler: " + err.message;
  }
}

async function onImportClick() {
  const staticRecords = window.ADDRESS_DATA || [];
  if (!staticRecords.length) {
    els.importStatus.textContent = "Keine Daten in data/adressen.js gefunden.";
    return;
  }
  const existing = await countOwnCustomers(state.user.uid);
  if (existing > 0) {
    els.importStatus.textContent = "Du hast bereits eigene Kunden – Import übersprungen.";
    return;
  }
  els.importBtn.disabled = true;
  await importStaticAddresses(state.user.uid, staticRecords, (done, total) => {
    els.importStatus.textContent = `Importiere … ${done}/${total}`;
  });
  els.importStatus.textContent = "Import abgeschlossen.";
  els.importBtn.disabled = false;
}

function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

// Schritt 1: Datei lesen und jede Zeile gegen die vorhandenen Firmen
// pruefen. Ergebnis ist ein Plan (neu / ergaenzen / bitte pruefen), der
// erst nach Klick auf "Import starten" ausgefuehrt wird.
async function onAdminImportClick() {
  const targetUid = els.adminImportUser.value;
  const file = els.adminImportFile.files[0];
  if (!targetUid) {
    els.adminImportStatus.textContent = "Bitte eine Person auswählen.";
    return;
  }
  if (!file) {
    els.adminImportStatus.textContent = "Bitte zuerst eine CSV-Datei auswählen.";
    return;
  }

  els.adminImportBtn.disabled = true;
  els.adminImportPreview.classList.add("hidden");
  els.adminImportPreview.innerHTML = "";
  state.importPlan = null;
  els.adminImportStatus.textContent = "Lese Datei …";
  try {
    const text = decodeCsvBytes(await readFileAsArrayBuffer(file));
    const records = parseNorthDataCsv(text);
    if (!records.length) {
      els.adminImportStatus.textContent = "Keine verwertbaren Zeilen in der Datei gefunden.";
      return;
    }
    els.adminImportStatus.textContent = "Gleiche " + records.length + " Zeilen mit den vorhandenen Firmen ab …";
    const index = await getDedupIndex(true);
    await ensureUsersCache();

    const plan = [];
    records.forEach((rec, i) => {
      const matches = findMatches(rec, index);
      // Sicherer Treffer auf genau eine Firma -> ergaenzen
      if (matches.level === "sure" && matches.sure.length === 1) {
        const target = matches.sure[0].firm;
        if (target.pendingNew) {
          // gleiche Firma steht mehrfach in der Datei -> Zeilen zusammenlegen
          Object.entries(rec).forEach(([k, v]) => {
            if ((target.rec[k] === undefined || target.rec[k] === "" || target.rec[k] === null) && v) target.rec[k] = v;
          });
          plan.push({ action: "skip", rec, reason: "doppelt in der Datei", fixed: true });
        } else {
          plan.push({ action: "merge", rec, target, reason: matches.sure[0].reasons.join(", "), fixed: true });
        }
        return;
      }
      if (matches.level === "none") {
        const item = { action: "new", rec, fixed: true };
        plan.push(item);
        addToIndex(index, { ...rec, id: "neu:" + i, pendingNew: true, rec });
        return;
      }
      // mehrere sichere oder nur moegliche Treffer -> bitte pruefen
      const candidates = [...matches.sure, ...matches.maybe].filter((m) => !m.firm.pendingNew);
      if (!candidates.length) {
        plan.push({ action: "skip", rec, reason: "vermutlich doppelt in der Datei", fixed: false, candidates: [] });
        return;
      }
      const item = { action: "new", rec, fixed: false, candidates };
      plan.push(item);
      addToIndex(index, { ...rec, id: "neu:" + i, pendingNew: true, rec });
    });

    state.importPlan = { plan, targetUid };
    renderImportPreview();
    els.adminImportStatus.textContent = "";
  } catch (err) {
    els.adminImportStatus.textContent = "Fehler: " + err.message;
    console.error(err);
  } finally {
    els.adminImportBtn.disabled = false;
  }
}

function renderImportPreview() {
  const { plan } = state.importPlan;
  const box = els.adminImportPreview;
  box.innerHTML = "";
  box.classList.remove("hidden");

  const fixedNew = plan.filter((p) => p.fixed && p.action === "new");
  const fixedMerge = plan.filter((p) => p.fixed && p.action === "merge");
  const fixedSkip = plan.filter((p) => p.fixed && p.action === "skip");
  const review = plan.filter((p) => !p.fixed);

  const summary = document.createElement("div");
  summary.className = "import-summary";
  summary.innerHTML =
    "<div><strong>" + fixedNew.length + "</strong> neu</div>" +
    "<div><strong>" + fixedMerge.length + "</strong> schon vorhanden – werden ergänzt und zusätzlich in den Pool der gewählten Person aufgenommen (bleiben auch bei der bisherigen Person)</div>" +
    (fixedSkip.length ? "<div><strong>" + fixedSkip.length + "</strong> doppelt in der Datei – zusammengelegt</div>" : "") +
    "<div><strong>" + review.length + "</strong> bitte prüfen</div>";
  box.appendChild(summary);

  const listDetails = (title, items, line) => {
    if (!items.length) return;
    const d = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = title + " (" + items.length + ")";
    d.appendChild(sum);
    const ul = document.createElement("ul");
    items.forEach((it) => {
      const li = document.createElement("li");
      li.textContent = line(it);
      ul.appendChild(li);
    });
    d.appendChild(ul);
    box.appendChild(d);
  };
  listDetails("Neu anlegen", fixedNew, (it) => it.rec.unternehmen + " – " + [it.rec.plz, it.rec.ort].filter(Boolean).join(" "));
  listDetails("Vorhandene ergänzen", fixedMerge, (it) => it.rec.unternehmen + " → " + it.target.unternehmen + " (" + it.reason + ")");

  if (review.length) {
    const h = document.createElement("h4");
    h.textContent = "Bitte prüfen";
    box.appendChild(h);
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Voreingestellt ist „Neu anlegen“. Wenn es dieselbe Firma ist, die passende vorhandene auswählen.";
    box.appendChild(hint);
    review.forEach((it, n) => {
      const card = document.createElement("div");
      card.className = "review-card";
      const head = document.createElement("div");
      head.innerHTML =
        "<strong>Aus der Datei: " + escapeHtml(it.rec.unternehmen) + "</strong><br>" + escapeHtml(firmShortLine(it.rec)) +
        (it.rec.registerNr ? "<br>" + escapeHtml(it.rec.registerNr) : "");
      card.appendChild(head);
      const name = "review-" + n;
      const addRadio = (value, html, checked) => {
        const lbl = document.createElement("label");
        lbl.className = "review-option";
        const r = document.createElement("input");
        r.type = "radio";
        r.name = name;
        r.value = value;
        r.checked = checked;
        r.addEventListener("change", () => {
          if (value === "new") {
            it.action = "new";
            it.target = null;
          } else if (value === "skip") {
            it.action = "skip";
            it.target = null;
          } else {
            it.action = "merge";
            it.target = it.candidates.find((c) => c.firm.id === value).firm;
          }
        });
        lbl.appendChild(r);
        const span = document.createElement("span");
        span.innerHTML = html;
        lbl.appendChild(span);
        card.appendChild(lbl);
      };
      it.candidates.forEach((c) => {
        const owner = ownerNameOf(c.firm.ownerUid);
        addRadio(
          c.firm.id,
          "Dieselbe wie <strong>" + escapeHtml(c.firm.unternehmen) + "</strong> – " + escapeHtml(firmShortLine(c.firm)) +
            (c.firm.registerNr ? " · " + escapeHtml(c.firm.registerNr) : "") +
            (owner ? " · bei " + escapeHtml(owner) : "") +
            '<br><span class="dupe-reason">' + escapeHtml(c.reasons.join(", ")) + "</span>",
          false
        );
      });
      addRadio("new", "Andere Firma – <strong>neu anlegen</strong>", it.action === "new");
      addRadio("skip", "Diese Zeile überspringen", it.action === "skip");
      box.appendChild(card);
    });
  }

  const startBtn = document.createElement("button");
  startBtn.type = "button";
  startBtn.className = "primary";
  startBtn.textContent = "Import starten";
  startBtn.addEventListener("click", () => executeImportPlan(startBtn));
  box.appendChild(startBtn);
}

async function executeImportPlan(btn) {
  if (!state.importPlan) return;
  const { plan, targetUid } = state.importPlan;
  btn.disabled = true;
  els.adminImportBtn.disabled = true;
  els.adminImportProgress.classList.remove("hidden");
  try {
    const result = await runImportPlan(plan, targetUid, state.user.uid, (done, total) => {
      els.adminImportProgressFill.style.width = Math.round((done / total) * 100) + "%";
      els.adminImportStatus.textContent = `Importiere … ${done}/${total}`;
    });
    els.adminImportStatus.textContent =
      `Fertig: ${result.created} neu angelegt, ${result.merged} vorhandene ergänzt, ${result.skipped} übersprungen.`;
    els.adminImportFile.value = "";
    els.adminImportPreview.classList.add("hidden");
    els.adminImportPreview.innerHTML = "";
    state.importPlan = null;
    invalidateDedupIndex();
  } catch (err) {
    els.adminImportStatus.textContent = "Fehler: " + err.message + " – bereits verarbeitete Zeilen sind gespeichert; die Datei kann gefahrlos erneut geprüft werden.";
    console.error(err);
    btn.disabled = false;
  } finally {
    els.adminImportProgress.classList.add("hidden");
    els.adminImportBtn.disabled = false;
  }
}

// ---------- Dubletten zusammenführen (nur "owner") ----------

async function onDupeSearchClick() {
  els.dupeSearchBtn.disabled = true;
  els.dupeGroups.innerHTML = "";
  els.dupeSearchStatus.textContent = "Suche …";
  try {
    const [firms] = await Promise.all([getAllCustomers(), ensureUsersCache()]);
    const groups = findDuplicateGroups(firms);
    els.dupeSearchStatus.textContent = groups.length
      ? groups.length + " mögliche Dubletten-Gruppe(n) gefunden. Bitte jeweils die Haupt-Firma wählen."
      : "Keine Dubletten gefunden.";
    groups.forEach((g) => els.dupeGroups.appendChild(buildDupeGroupCard(g)));
  } catch (err) {
    els.dupeSearchStatus.textContent = "Fehler: " + err.message;
  } finally {
    els.dupeSearchBtn.disabled = false;
  }
}

// Vorschlag fuer die Haupt-Firma: die mit den meisten Daten (Besuch,
// Mitglied, ToDo), bei Gleichstand die aelteste.
function firmWeight(f) {
  let w = 0;
  if (f.lastVisitedAt) w += 4;
  if (f.membershipSigned) w += 4;
  if (f.consultationRequested) w += 2;
  if (f.openTodo && f.openTodo.text) w += 2;
  w += (f.contacts || []).length;
  return w;
}

function buildDupeGroupCard(group) {
  const card = document.createElement("div");
  card.className = "review-card";
  const firms = group.firms.slice().sort((a, b) => {
    const d = firmWeight(b) - firmWeight(a);
    if (d) return d;
    return (toJsDate(a.createdAt) || 0) - (toJsDate(b.createdAt) || 0);
  });
  const reason = document.createElement("p");
  reason.className = "dupe-reason";
  reason.textContent = "Grund: " + group.reasons.join(", ");
  card.appendChild(reason);

  const groupName = "dupe-" + firms[0].id;
  firms.forEach((f, i) => {
    const lbl = document.createElement("label");
    lbl.className = "review-option";
    const r = document.createElement("input");
    r.type = "radio";
    r.name = groupName;
    r.value = f.id;
    r.checked = i === 0;
    lbl.appendChild(r);
    const span = document.createElement("span");
    const bits = [];
    const owner = ownerNameOf(f.ownerUid);
    if (owner) bits.push("bei " + owner);
    const created = toJsDate(f.createdAt);
    if (created) bits.push("angelegt " + created.toLocaleDateString("de-DE"));
    if (f.lastVisitedAt) bits.push("besucht " + formatDate(f.lastVisitedAt));
    if (f.membershipSigned) bits.push("Mitglied");
    if (f.openTodo && f.openTodo.text) bits.push("offenes ToDo");
    if (f.source) bits.push("Quelle: " + f.source);
    span.innerHTML =
      "<strong>" + escapeHtml(f.unternehmen) + "</strong> – " + escapeHtml(firmShortLine(f)) +
      (f.registerNr ? " · " + escapeHtml(f.registerNr) : "") +
      '<br><span class="dupe-reason">' + escapeHtml(bits.join(" · ")) + "</span>";
    lbl.appendChild(span);
    card.appendChild(lbl);
  });

  const status = document.createElement("p");
  status.className = "hint";
  const actions = document.createElement("div");
  actions.className = "dupe-actions";
  const mergeBtn = document.createElement("button");
  mergeBtn.type = "button";
  mergeBtn.className = "primary";
  mergeBtn.textContent = "Zusammenführen (gewählte bleibt)";
  const notBtn = document.createElement("button");
  notBtn.type = "button";
  notBtn.className = "secondary";
  notBtn.textContent = "Sind verschiedene Firmen";
  actions.appendChild(mergeBtn);
  actions.appendChild(notBtn);
  card.appendChild(actions);
  card.appendChild(status);

  mergeBtn.addEventListener("click", async () => {
    const chosenId = card.querySelector('input[name="' + groupName + '"]:checked').value;
    const primary = firms.find((f) => f.id === chosenId);
    const secondaries = firms.filter((f) => f.id !== chosenId);
    if (!confirm("„" + primary.unternehmen + "“ behalten und " + secondaries.length + " weitere(n) Eintrag/Einträge hineinführen und löschen?")) return;
    mergeBtn.disabled = true;
    notBtn.disabled = true;
    status.textContent = "Führe zusammen …";
    try {
      await mergeDuplicateFirms(primary, secondaries);
      invalidateDedupIndex();
      card.innerHTML = '<p class="hint">✓ Zusammengeführt: ' + escapeHtml(primary.unternehmen) + "</p>";
    } catch (err) {
      status.textContent = "Fehler: " + err.message;
      mergeBtn.disabled = false;
      notBtn.disabled = false;
    }
  });
  notBtn.addEventListener("click", async () => {
    notBtn.disabled = true;
    try {
      await markNotDuplicate(firms.map((f) => f.id));
      card.innerHTML = '<p class="hint">Gemerkt: verschiedene Firmen – wird nicht mehr vorgeschlagen.</p>';
    } catch (err) {
      status.textContent = "Fehler: " + err.message;
      notBtn.disabled = false;
    }
  });
  return card;
}

// ---------- Städte / Auswahl ----------

function regroupByCity() {
  state.byCity = {};
  state.customers.forEach((a) => {
    const city = a.ort || "(ohne Ort)";
    if (!state.byCity[city]) state.byCity[city] = [];
    state.byCity[city].push(a);
  });
}

function populateCitySelect() {
  const previous = new Set(selectedCities());
  const cities = Object.keys(state.byCity).sort((a, b) => a.localeCompare(b, "de"));
  const frag = document.createDocumentFragment();
  cities.forEach((city) => {
    const n = state.byCity[city].length;
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = city;
    if (previous.has(city)) input.checked = true;
    label.appendChild(input);
    label.appendChild(document.createTextNode(` ${city} (${n} ${n === 1 ? "Adresse" : "Adressen"})`));
    frag.appendChild(label);
  });
  els.citySelect.innerHTML = "";
  els.citySelect.appendChild(frag);
}

function selectedCities() {
  return Array.from(els.citySelect.querySelectorAll("input[type=checkbox]:checked")).map((cb) => cb.value);
}

function currentStartMode() {
  const checked = document.querySelector('input[name="start-mode"]:checked');
  return checked ? checked.value : "first";
}

function streetKey(a) {
  return (a.strasse || "") + "|" + (a.plz || "");
}

function onCityChange() {
  populateStreetSelect();
  refreshStartAddressOptions();
}

function populateStreetSelect() {
  const cities = selectedCities();
  const addresses = cities.flatMap((c) => state.byCity[c] || []).filter((a) => a.hasAddress);
  const byKey = new Map();
  addresses.forEach((a) => {
    const key = streetKey(a);
    if (!byKey.has(key)) byKey.set(key, { strasse: a.strasse, plz: a.plz, count: 0 });
    byKey.get(key).count++;
  });
  const entries = Array.from(byKey.entries()).sort((a, b) => a[1].strasse.localeCompare(b[1].strasse, "de"));
  els.streetSelect.innerHTML = "";
  entries.forEach(([key, info]) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = key;
    label.appendChild(input);
    label.appendChild(document.createTextNode(` ${info.strasse} (${info.plz}) – ${info.count} ${info.count === 1 ? "Kunde" : "Kunden"}`));
    els.streetSelect.appendChild(label);
  });
}

function selectedStreetKeys() {
  return Array.from(els.streetSelect.querySelectorAll("input[type=checkbox]:checked")).map((cb) => cb.value);
}

// Adressen des gewaehlten Orts, optional weiter eingeschraenkt auf die
// ausgewaehlten Straßen (leere Auswahl = keine Einschraenkung).
function filteredCityAddresses() {
  const cities = selectedCities();
  const all = cities.flatMap((c) => state.byCity[c] || []);
  const keys = selectedStreetKeys();
  if (!keys.length) return all;
  const keySet = new Set(keys);
  return all.filter((a) => keySet.has(streetKey(a)));
}

function refreshStartAddressOptions() {
  const addresses = filteredCityAddresses().filter((a) => a.hasAddress);
  const frag = document.createDocumentFragment();
  addresses.forEach((a) => {
    const opt = document.createElement("option");
    opt.value = a.id;
    opt.textContent = a.unternehmen + " – " + a.strasse;
    frag.appendChild(opt);
  });
  els.startAddressSelect.innerHTML = "";
  els.startAddressSelect.appendChild(frag);
}

function onStartModeChange() {
  const mode = currentStartMode();
  els.startAddressSelect.classList.toggle("hidden", mode !== "address");
  els.startFreeAddress.classList.toggle("hidden", mode !== "frei");
  els.gpsStatus.classList.toggle("hidden", mode !== "gps");
  if (mode === "gps") requestGpsLocation();
}

function onDestinationToggle() {
  const enabled = els.destinationEnabled.checked;
  els.destinationAddress.classList.toggle("hidden", !enabled);
  els.destinationHint.classList.toggle("hidden", !enabled);
  els.returnToStartField.classList.toggle("hidden", enabled);
  if (enabled) els.returnToStart.checked = false;
}

function requestGpsLocation() {
  els.gpsStatus.textContent = "Standort wird ermittelt …";
  if (!navigator.geolocation) {
    els.gpsStatus.textContent = "Geolocation wird von diesem Browser nicht unterstützt.";
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.gpsCoords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      els.gpsStatus.textContent = "Standort erkannt (Genauigkeit ±" + Math.round(pos.coords.accuracy) + " m).";
    },
    (err) => {
      state.gpsCoords = null;
      els.gpsStatus.textContent = "Standort konnte nicht ermittelt werden (" + err.message + ").";
    },
    { enableHighAccuracy: true, timeout: 15000 }
  );
}

// ---------- Geokodierung (Nominatim), Cache in Firestore je Kunde ----------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function geocodeOne(addr) {
  if (typeof addr.lat === "number" && typeof addr.lon === "number") {
    return { coords: { lat: addr.lat, lon: addr.lon }, fromCache: true };
  }
  const url = NOMINATIM_URL + "?format=jsonv2&limit=1&countrycodes=de&q=" + encodeURIComponent(addr.geocodeQuery);
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const json = await res.json();
    let coords = null;
    if (json && json.length) {
      coords = { lat: parseFloat(json[0].lat), lon: parseFloat(json[0].lon) };
      saveGeocodeResult(addr.id, coords).catch(() => {});
    }
    return { coords, fromCache: false };
  } catch (e) {
    return { coords: null, fromCache: false, error: true };
  }
}

// Freie Adresse (Start Punkt A oder Ziel Punkt B), nicht an einen Kunden
// gebunden - daher kein Firestore-Cache wie bei geocodeOne.
async function geocodeFreeText(query) {
  const url = NOMINATIM_URL + "?format=jsonv2&limit=1&countrycodes=de&q=" + encodeURIComponent(query);
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const json = await res.json();
  if (!json || !json.length) return null;
  return { lat: parseFloat(json[0].lat), lon: parseFloat(json[0].lon) };
}

// Platzhalter-"Kunde" fuer Start-/Zielpunkte, die keine echten Kunden sind
// (GPS-Standort, frei eingegebene Start-Adresse, festes Ziel). `waypoint`
// unterscheidet sie in der Ergebnisliste/Karte von echten Kundenstopps.
function makeWaypointMeta(label, role) {
  return { waypoint: true, role, label };
}

async function geocodeAll(addresses, onProgress) {
  const results = [];
  for (let i = 0; i < addresses.length; i++) {
    const addr = addresses[i];
    onProgress(i, addresses.length, addr);
    const r = await geocodeOne(addr);
    results.push({ addr, coords: r.coords });
    if (!r.fromCache) await sleep(NOMINATIM_DELAY_MS);
  }
  return results;
}

function fetchDurationMatrix(points) {
  const coordStr = points.map((p) => p.lon + "," + p.lat).join(";");
  const url = OSRM_TABLE_URL + coordStr + "?annotations=duration,distance";
  return fetch(url)
    .then((res) => res.json())
    .then((json) => {
      if (json.code !== "Ok") throw new Error("OSRM table: " + json.code);
      return { durations: json.durations, distances: json.distances };
    });
}

function fetchRouteGeometry(pointsInOrder) {
  const coordStr = pointsInOrder.map((p) => p.lon + "," + p.lat).join(";");
  const url = OSRM_ROUTE_URL + coordStr + "?overview=full&geometries=geojson";
  return fetch(url)
    .then((res) => res.json())
    .then((json) => {
      if (json.code !== "Ok" || !json.routes || !json.routes.length) throw new Error("OSRM route: " + json.code);
      return json.routes[0];
    });
}

// ---------- TSP: nearest-neighbour + 2-opt ----------

// `end` (optional): Index, der als letzter Stopp reserviert wird (festes
// Ziel Punkt B). Wird beim Aufbau der Tour ausgeklammert und erst ganz zum
// Schluss angehängt; twoOptImprove laesst Anfang und Ende einer offenen
// Tour ohnehin unangetastet, dadurch bleibt das Ziel fixiert.
function nearestNeighborTour(cost, n, start, end) {
  const visited = new Array(n).fill(false);
  const tour = [start];
  visited[start] = true;
  const hasFixedEnd = end !== null && end !== undefined;
  if (hasFixedEnd) visited[end] = true;
  const stepsBeforeEnd = n - 1 - (hasFixedEnd ? 1 : 0);
  for (let step = 0; step < stepsBeforeEnd; step++) {
    const last = tour[tour.length - 1];
    let best = -1;
    let bestCost = Infinity;
    for (let j = 0; j < n; j++) {
      if (!visited[j] && cost[last][j] < bestCost) {
        bestCost = cost[last][j];
        best = j;
      }
    }
    tour.push(best);
    visited[best] = true;
  }
  if (hasFixedEnd) tour.push(end);
  return tour;
}

function tourCost(cost, tour, closed) {
  let total = 0;
  for (let i = 0; i < tour.length - 1; i++) total += cost[tour[i]][tour[i + 1]];
  if (closed) total += cost[tour[tour.length - 1]][tour[0]];
  return total;
}

function twoOptImprove(cost, tour, closed) {
  const n = tour.length;
  if (n < 4) return tour;
  const next = (idx) => (idx + 1) % n;
  let improved = true;
  while (improved) {
    improved = false;
    const jMax = closed ? n - 1 : n - 2;
    for (let i = 1; i < n - 1; i++) {
      for (let j = i + 1; j <= jMax; j++) {
        const jn = closed ? next(j) : j + 1;
        if (jn === i) continue;
        const d0 = cost[tour[i - 1]][tour[i]] + cost[tour[j]][tour[jn]];
        const d1 = cost[tour[i - 1]][tour[j]] + cost[tour[i]][tour[jn]];
        if (d1 < d0 - 1e-6) {
          let lo = i,
            hi = j;
          while (lo < hi) {
            const tmp = tour[lo];
            tour[lo] = tour[hi];
            tour[hi] = tmp;
            lo++;
            hi--;
          }
          improved = true;
        }
      }
    }
  }
  return tour;
}

function solveTour(cost, n, fixedStart, closed, fixedEnd) {
  const end = fixedEnd === undefined ? null : fixedEnd;
  let starts;
  if (fixedStart !== null) {
    starts = [fixedStart];
  } else if (n <= MAX_MULTISTART_N) {
    starts = Array.from({ length: n }, (_, i) => i).filter((i) => i !== end);
  } else {
    starts = [end === 0 ? 1 : 0];
  }
  let bestTour = null;
  let bestCost = Infinity;
  starts.forEach((s) => {
    let tour = nearestNeighborTour(cost, n, s, end);
    tour = twoOptImprove(cost, tour, closed);
    const c = tourCost(cost, tour, closed);
    if (c < bestCost) {
      bestCost = c;
      bestTour = tour;
    }
  });
  return { tour: bestTour, cost: bestCost };
}

function formatDuration(seconds) {
  const min = Math.round(seconds / 60);
  if (min < 60) return min + " min";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h + " h " + (m ? m + " min" : "");
}

function formatDistance(meters) {
  return (meters / 1000).toFixed(1).replace(".", ",") + " km";
}

function formatEuro(n) {
  if (typeof n !== "number") return null;
  return n.toLocaleString("de-DE", { maximumFractionDigits: 0 }) + " €";
}

function formatEuroPrecise(n) {
  const num = typeof n === "number" ? n : 0;
  return num.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

function formatPercent(n) {
  if (typeof n !== "number") return null;
  return n.toLocaleString("de-DE", { maximumFractionDigits: 1 }) + " %";
}

// Finanzkennzahlen (aus North Data) als uebersichtliches Raster in
// Gruppen. Nur Werte, die vorhanden sind, werden gezeigt.
const FIN_GROUPS = [
  ["Größe", [
    ["umsatz", "Umsatz", "eur"], ["umsatzCagr", "Umsatz-Wachstum p. a. (CAGR)", "pct"],
    ["gewinn", "Gewinn", "eur"], ["gewinnCagr", "Gewinn-Wachstum p. a. (CAGR)", "pct"],
    ["bilanzsumme", "Bilanzsumme", "eur"], ["mitarbeiterzahl", "Mitarbeiter", "num"],
    ["stammkapital", "Stamm-/Grundkapital", "eur"],
  ]],
  ["Liquidität", [
    ["kassenbestand", "Kassenbestand", "eur"], ["forderungen", "Forderungen", "eur"],
    ["verbindlichkeiten", "Verbindlichkeiten", "eur"],
  ]],
  ["Kapital & Rendite", [
    ["eigenkapital", "Eigenkapital", "eur"], ["ekQuote", "Eigenkapitalquote", "pct"],
    ["ekRendite", "Eigenkapitalrendite", "pct"], ["umsatzrendite", "Umsatzrendite", "pct"],
  ]],
  ["Kosten & Steuern", [
    ["personalaufwand", "Personalaufwand", "eur"], ["personalaufwandProMitarbeiter", "Personalaufwand je Mitarbeiter", "eur"],
    ["umsatzProMitarbeiter", "Umsatz je Mitarbeiter", "eur"], ["materialaufwand", "Materialaufwand", "eur"],
    ["steuern", "Steuern", "eur"], ["steuerQuote", "Steuerquote", "pct"],
  ]],
  ["Vorsorge & Vermögen", [
    ["pensionsrueckstellungenEur", "Pensionsrückstellungen", "eur"], ["immobilien", "Immobilien und Grundstücke", "eur"],
  ]],
  ["Weiteres", [
    ["foerdersummeProJahr", "Fördersumme pro Jahr", "eur"], ["foerderungenProJahr", "Förderungen pro Jahr", "num"],
    ["patenteProJahr", "Patente pro Jahr", "num"], ["markenProJahr", "Marken pro Jahr", "num"],
  ]],
];

function formatFinValue(v, kind) {
  if (typeof v !== "number") return null;
  if (kind === "eur") return formatEuro(v);
  if (kind === "pct") return formatPercent(v);
  return v.toLocaleString("de-DE");
}

function buildFinancialsText(f) {
  let html = "";
  FIN_GROUPS.forEach(([title, fields]) => {
    const rows = fields
      .map(([key, label, kind]) => [label, formatFinValue(f[key], kind)])
      .filter(([, v]) => v !== null);
    if (!rows.length) return;
    html +=
      '<div class="fin-group"><span class="fin-group-title">' + escapeHtml(title) + "</span><dl>" +
      rows.map(([l, v]) => "<dt>" + escapeHtml(l) + "</dt><dd>" + escapeHtml(v) + "</dd>").join("") +
      "</dl></div>";
  });
  if (typeof f.pensionsrueckstellungenEur !== "number" && f.pensionsrueckstellungen) {
    html += '<div class="fin-group"><span class="fin-group-title">Vorsorge</span><dl><dt>Pensionsrückstellungen</dt><dd>vorhanden</dd></dl></div>';
  }
  if (!html) return "";
  return (
    '<span class="label">Kennzahlen' + (f.finanzkennzahlenDatum ? " · Stand " + escapeHtml(f.finanzkennzahlenDatum) : "") + " · nur für dich</span>" +
    '<div class="fin-grid">' + html + "</div>"
  );
}

// Pensionsrückstellungen kommen nicht aus dem North-Data-Import und
// muessen manuell erfasst werden - deshalb eigenes, "owner"-only
// editierbares Kontrollkaestchen auf der Kundenseite (Lesen ist über
// buildFinancialsText/financialsAccess auch für freigegebene Kolleg:innen
// möglich, Schreiben bleibt "owner" vorbehalten, siehe firestore.rules).
function buildPensionToggle(meta) {
  const wrap = document.createElement("label");
  wrap.className = "checkbox pension-toggle";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = Boolean(meta.financials && meta.financials.pensionsrueckstellungen);
  input.addEventListener("change", async () => {
    input.disabled = true;
    try {
      await setPensionsrueckstellungen(meta.id, input.checked);
      meta.financials = { ...(meta.financials || {}), pensionsrueckstellungen: input.checked };
      renderCustomerPage(meta);
    } catch (err) {
      alert("Konnte nicht gespeichert werden: " + err.message);
      input.checked = !input.checked;
      input.disabled = false;
    }
  });
  wrap.appendChild(input);
  wrap.appendChild(document.createTextNode(" Pensionsrückstellungen vorhanden (nur für dich sichtbar/änderbar)"));
  return wrap;
}

function formatDate(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString("de-DE") + " " + d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

function setProgress(fraction, label) {
  els.progress.classList.remove("hidden");
  els.progressFill.style.width = Math.round(fraction * 100) + "%";
  els.progressLabel.textContent = label;
}

function hideProgress() {
  els.progress.classList.add("hidden");
}

// ---------- Route berechnen ----------

async function onComputeClick() {
  const cities = selectedCities();
  if (!cities.length) {
    alert("Bitte zuerst mindestens einen Ort auswählen.");
    return;
  }
  state.resultsMode = "tour";
  renderView();
  const city = cities.join(", ");
  const mode = currentStartMode();
  if (mode === "gps" && !state.gpsCoords) {
    alert("Standort noch nicht verfügbar. Bitte GPS-Freigabe im Browser erlauben und erneut versuchen.");
    return;
  }
  const startFreeText = els.startFreeAddress.value.trim();
  if (mode === "frei" && !startFreeText) {
    alert("Bitte eine Start-Adresse eingeben (z. B. PLZ + Ort + Straße).");
    return;
  }
  const destinationOn = els.destinationEnabled.checked;
  const destinationText = els.destinationAddress.value.trim();
  if (destinationOn) {
    if (mode === "first") {
      alert('Für ein festes Ziel bitte zuerst oben einen Startpunkt wählen (nicht "Beliebig").');
      return;
    }
    if (!destinationText) {
      alert("Bitte eine Ziel-Adresse eingeben.");
      return;
    }
  }

  els.computeBtn.disabled = true;
  els.resultsPanel.classList.add("hidden");

  try {
    const all = filteredCityAddresses();
    const withAddress = all.filter((a) => a.hasAddress);
    const withoutAddress = all.filter((a) => !a.hasAddress);

    if (withAddress.length === 0) {
      hideProgress();
      renderNoRoute(city, withoutAddress);
      return;
    }

    setProgress(0, "Start-/Zieladresse werden geokodiert …");
    const startFreeCoords = mode === "frei" ? await geocodeFreeText(startFreeText) : null;
    if (mode === "frei" && !startFreeCoords) {
      hideProgress();
      alert("Die Start-Adresse konnte nicht gefunden werden. Bitte präzisieren (PLZ, Ort, Straße).");
      return;
    }
    const destinationCoords = destinationOn ? await geocodeFreeText(destinationText) : null;
    if (destinationOn && !destinationCoords) {
      hideProgress();
      alert("Die Ziel-Adresse konnte nicht gefunden werden. Bitte präzisieren (PLZ, Ort, Straße).");
      return;
    }

    setProgress(0, "Adressen werden geokodiert (0/" + withAddress.length + ") …");
    const geocoded = await geocodeAll(withAddress, (i, total, addr) => {
      setProgress(i / total, "Geokodiere " + (i + 1) + "/" + total + ": " + addr.unternehmen);
    });

    const resolved = geocoded.filter((g) => g.coords);
    const failed = geocoded.filter((g) => !g.coords).map((g) => g.addr);

    if (resolved.length === 0) {
      hideProgress();
      renderNoRoute(city, withoutAddress.concat(failed));
      return;
    }

    setProgress(1, "Fahrzeiten werden berechnet …");

    const points = [];
    const stopMeta = [];
    let fixedStartIndex = null;

    if (mode === "gps") {
      points.push(state.gpsCoords);
      stopMeta.push(makeWaypointMeta("Mein Standort (Startpunkt)", "start"));
      fixedStartIndex = 0;
    } else if (mode === "frei") {
      points.push(startFreeCoords);
      stopMeta.push(makeWaypointMeta("Start: " + startFreeText, "start"));
      fixedStartIndex = 0;
    } else if (mode === "address") {
      const chosenId = els.startAddressSelect.value;
      let chosenIdx = resolved.findIndex((g) => g.addr.id === chosenId);
      if (chosenIdx === -1) chosenIdx = 0;
      const chosen = resolved.splice(chosenIdx, 1)[0];
      resolved.unshift(chosen);
      fixedStartIndex = 0;
    }

    resolved.forEach((g) => {
      points.push(g.coords);
      stopMeta.push(g.addr);
    });

    let fixedEndIndex = null;
    if (destinationOn) {
      points.push(destinationCoords);
      stopMeta.push(makeWaypointMeta("Ziel: " + destinationText, "end"));
      fixedEndIndex = points.length - 1;
    }

    const n = points.length;
    const matrix = await fetchDurationMatrix(points);

    const closed = destinationOn ? false : els.returnToStart.checked;
    const result = solveTour(matrix.durations, n, fixedStartIndex, closed, fixedEndIndex);
    const orderIdx = result.tour;

    const orderedPoints = orderIdx.map((i) => points[i]);
    const orderedMeta = orderIdx.map((i) => stopMeta[i]);

    const legDurations = [];
    const legDistances = [];
    for (let k = 0; k < orderIdx.length - 1; k++) {
      legDurations.push(matrix.durations[orderIdx[k]][orderIdx[k + 1]]);
      legDistances.push(matrix.distances[orderIdx[k]][orderIdx[k + 1]]);
    }
    let totalDuration = legDurations.reduce((a, b) => a + b, 0);
    let totalDistance = legDistances.reduce((a, b) => a + b, 0);
    if (closed) {
      const lastIdx = orderIdx[orderIdx.length - 1];
      const firstIdx = orderIdx[0];
      totalDuration += matrix.durations[lastIdx][firstIdx];
      totalDistance += matrix.distances[lastIdx][firstIdx];
    }

    // Umweg je Zwischenstopp ggue. dem direkten Weg vom vorherigen zum
    // naechsten Punkt - zeigt, wer wirklich "auf dem Weg" liegt, wenn ein
    // festes Ziel vorgegeben ist.
    let detours = null;
    let directDuration = null;
    let directDistance = null;
    if (fixedEndIndex !== null) {
      directDuration = matrix.durations[fixedStartIndex][fixedEndIndex];
      directDistance = matrix.distances[fixedStartIndex][fixedEndIndex];
      detours = new Array(orderIdx.length).fill(null);
      for (let k = 1; k < orderIdx.length - 1; k++) {
        const prev = orderIdx[k - 1];
        const cur = orderIdx[k];
        const next = orderIdx[k + 1];
        detours[k] = matrix.durations[prev][cur] + matrix.durations[cur][next] - matrix.durations[prev][next];
      }
    }

    let routeGeometry = null;
    try {
      const routePoints = closed ? orderedPoints.concat([orderedPoints[0]]) : orderedPoints;
      const route = await fetchRouteGeometry(routePoints);
      routeGeometry = route.geometry;
    } catch (e) {
      routeGeometry = null;
    }

    if (state.canSeeFinancials) {
      setProgress(1, "Lade Finanzkennzahlen …");
      await Promise.all(
        orderedMeta.map(async (meta) => {
          if (!meta || meta.waypoint || !canSeeFinancialsOf(meta)) return;
          try {
            meta.financials = await getFinancials(meta.id);
          } catch (e) {
            meta.financials = null;
          }
        })
      );
    }

    hideProgress();
    renderResults({
      city,
      orderedPoints,
      orderedMeta,
      legDurations,
      legDistances,
      totalDuration,
      totalDistance,
      closed,
      routeGeometry,
      unresolved: withoutAddress.concat(failed),
      detours,
      directDuration,
      directDistance,
    });
  } catch (err) {
    hideProgress();
    alert("Bei der Berechnung ist ein Fehler aufgetreten: " + err.message + "\nBitte Internetverbindung prüfen und erneut versuchen.");
    console.error(err);
  } finally {
    els.computeBtn.disabled = false;
  }
}

function renderNoRoute(city, unresolved) {
  els.resultsPanel.classList.remove("hidden");
  els.resultsTitle.textContent = city + ": keine Route berechenbar";
  els.resultsDirectHint.classList.add("hidden");
  els.mapsLinks.classList.add("hidden");
  els.mapsLinksToggle.classList.add("hidden");
  els.mapDiv.classList.add("hidden");
  els.stopList.innerHTML = "";
  renderUnresolved(unresolved);
}

function renderUnresolved(list) {
  if (!list.length) {
    els.unresolved.classList.add("hidden");
    return;
  }
  els.unresolved.classList.remove("hidden");
  els.unresolvedList.innerHTML = "";
  list.forEach((a) => {
    const li = document.createElement("li");
    const parts = [a.unternehmen];
    const addr = [a.strasse, [a.plz, a.ort].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    if (addr) parts.push(addr);
    li.textContent = parts.join(" – ");
    els.unresolvedList.appendChild(li);
  });
}

function renderResults(r) {
  els.resultsPanel.classList.remove("hidden");
  els.mapDiv.classList.remove("hidden");
  els.mapsLinksToggle.classList.remove("hidden");

  const stopCount = r.orderedMeta.filter((m) => m && !m.waypoint).length;
  els.resultsTitle.textContent =
    r.city + ": " + stopCount + " Stopps – " + formatDistance(r.totalDistance) + " · " + formatDuration(r.totalDuration) + (r.closed ? " (Rundtour)" : "");

  if (typeof r.directDuration === "number") {
    const extra = r.totalDuration - r.directDuration;
    els.resultsDirectHint.textContent =
      "Direkt vom Start zum Ziel (ohne Zwischenstopps): " +
      formatDistance(r.directDistance) +
      " · " +
      formatDuration(r.directDuration) +
      " – mit allen Stopps dazwischen " +
      (extra > 1 ? "+" + formatDuration(extra) + " Umweg" : "praktisch kein Umweg");
    els.resultsDirectHint.classList.remove("hidden");
  } else {
    els.resultsDirectHint.classList.add("hidden");
  }

  renderMap(r);
  renderStopList(r);
  renderMapsLinks(r);
  renderUnresolved(r.unresolved);
}

function renderMap(r) {
  if (!map) {
    map = L.map(els.mapDiv);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap-Mitwirkende",
    }).addTo(map);
  }
  if (mapLayer) map.removeLayer(mapLayer);
  mapLayer = L.layerGroup().addTo(map);

  r.orderedPoints.forEach((p, i) => {
    const meta = r.orderedMeta[i];
    const isStart = i === 0;
    const isEnd = Boolean(meta && meta.waypoint && meta.role === "end");
    const isVisited = Boolean(meta && !meta.waypoint && meta.lastVisitedAt);
    const label = isStart ? "Start" : isEnd ? "Ziel" : String(i);
    const color = isStart ? "#2c9e6b" : isEnd ? "#b6316c" : isVisited ? "#b45309" : "#1a5fb4";
    const icon = L.divIcon({
      className: "",
      html:
        '<div style="background:' +
        color +
        ';color:#fff;border-radius:50%;width:26px;height:26px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;border:2px solid white;box-shadow:0 1px 3px rgba(0,0,0,.4);">' +
        label +
        "</div>",
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });
    const marker = L.marker([p.lat, p.lon], { icon }).addTo(mapLayer);
    const popupText =
      meta && meta.waypoint
        ? escapeHtml(meta.label)
        : meta
        ? "<strong>" + escapeHtml(meta.unternehmen) + "</strong><br>" + escapeHtml(meta.strasse)
        : "Mein Standort";
    marker.bindPopup(popupText);
  });

  if (r.routeGeometry) {
    const latlngs = r.routeGeometry.coordinates.map((c) => [c[1], c[0]]);
    L.polyline(latlngs, { color: "#1a5fb4", weight: 4, opacity: 0.75 }).addTo(mapLayer);
  } else {
    const straight = r.orderedPoints.map((p) => [p.lat, p.lon]);
    L.polyline(straight, { color: "#1a5fb4", weight: 3, opacity: 0.5, dashArray: "6 6" }).addTo(mapLayer);
  }

  const bounds = L.latLngBounds(r.orderedPoints.map((p) => [p.lat, p.lon]));
  map.fitBounds(bounds, { padding: [30, 30] });
  setTimeout(() => map.invalidateSize(), 50);
}

function renderStopList(r) {
  els.stopList.innerHTML = "";
  r.orderedMeta.forEach((meta, i) => {
    const li = document.createElement("li");
    const isStart = i === 0;
    const isEnd = Boolean(meta && meta.waypoint && meta.role === "end");
    const isVisited = Boolean(meta && !meta.waypoint && meta.lastVisitedAt);

    const idxSpan = document.createElement("span");
    idxSpan.className = "stop-index" + (isStart ? " start" : isEnd ? " end" : isVisited ? " visited" : "");
    idxSpan.textContent = isStart ? "S" : isEnd ? "Z" : String(i);
    li.appendChild(idxSpan);

    const body = document.createElement("div");
    body.className = "stop-body";

    if (meta && meta.waypoint) {
      body.innerHTML = '<div class="company">' + escapeHtml(meta.label) + "</div>";
    } else {
      body.innerHTML = buildCustomerDetailsHtml(meta);
      body.appendChild(buildTagsSection(meta));
      body.appendChild(buildVisitControls(meta));
      body.appendChild(buildCustomerQrCode(meta));
    }

    if (i > 0) {
      const leg = document.createElement("div");
      leg.className = "leg";
      let legText = "→ " + formatDistance(r.legDistances[i - 1]) + ", " + formatDuration(r.legDurations[i - 1]) + " ab vorherigem Stopp";
      if (r.detours && typeof r.detours[i] === "number" && r.detours[i] > 1) {
        legText += " · Umweg ggü. direkter Strecke: +" + formatDuration(r.detours[i]);
      }
      leg.textContent = legText;
      body.appendChild(leg);
    }

    li.appendChild(body);
    els.stopList.appendChild(li);
  });

  if (r.closed) {
    const li = document.createElement("li");
    const idxSpan = document.createElement("span");
    idxSpan.className = "stop-index start";
    idxSpan.textContent = "S";
    li.appendChild(idxSpan);
    const body = document.createElement("div");
    body.className = "stop-body";
    body.innerHTML = '<div class="company">Zurück zum Start</div>';
    li.appendChild(body);
    els.stopList.appendChild(li);
  }
}

// QR-Code je Kunde: verlinkt zurueck in die App (fuer Ausdrucke/PDF), damit
// man nach einem Besuch direkt zum Kunden springen und ihn eintragen kann.
function buildCustomerQrCode(meta) {
  const wrap = document.createElement("div");
  wrap.className = "qr-code";
  try {
    const url = location.origin + location.pathname + "?customer=" + encodeURIComponent(meta.id);
    const qr = window.qrcode(0, "M");
    qr.addData(url);
    qr.make();
    wrap.innerHTML = qr.createSvgTag({ cellSize: 3, margin: 2 });
  } catch (e) {
    console.error("QR-Code konnte nicht erzeugt werden", e);
  }
  return wrap;
}

function buildCustomerDetailsHtml(meta) {
  const isVisited = Boolean(meta.lastVisitedAt);
  const addrLine = [meta.strasse, [meta.plz, meta.ort].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  let html =
    '<div class="company"><a href="?customer=' +
    encodeURIComponent(meta.id) +
    '" class="open-customer-link" data-customer-id="' +
    escapeHtml(meta.id) +
    '">' +
    escapeHtml(meta.unternehmen) +
    "</a></div>";
  html += '<div class="address">' + escapeHtml(addrLine) + "</div>";

  // Reihenfolge (Absprache mit Matthias): Adresse, Kontaktdaten,
  // Geschäftsführer - jeweils mit sichtbarem Abstand dazwischen (siehe CSS
  // .contact/.geschaeftsfuehrer margin-top).
  const contactBits = [];
  if (meta.telefon) contactBits.push(escapeHtml(meta.telefon));
  if (meta.email) contactBits.push(escapeHtml(meta.email));
  if (meta.website) contactBits.push(escapeHtml(meta.website));
  if (contactBits.length) html += '<div class="contact">' + contactBits.join(" · ") + "</div>";
  if (meta.registerNr) html += '<div class="register">' + escapeHtml(meta.registerNr) + "</div>";
  if (meta.northDataStatus && !/aktiv/i.test(meta.northDataStatus)) html += '<div class="nd-status">Status laut Register: ' + escapeHtml(meta.northDataStatus) + "</div>";
  if (meta.gegenstand) html += '<div class="gegenstand"><span class="label">Unternehmensgegenstand:</span> ' + escapeHtml(meta.gegenstand) + "</div>";
  html += firmStatusHtml(meta);

  // "Ges. Vertreter" aus North Data sind i.d.R. die Geschäftsführer -
  // deshalb einheitlich so benannt statt "Vertretung". Pipe als Trenner
  // (statt Komma), damit mehrere Namen klar auseinanderzuhalten sind.
  const vertreter = [meta.vertreter1, meta.vertreter2, meta.vertreter3].filter(Boolean);
  if (vertreter.length) {
    html += '<div class="geschaeftsfuehrer">Geschäftsführer: ' + vertreter.map(escapeHtml).join(" | ") + "</div>";
  } else if (meta.inhaber) {
    html += '<div class="geschaeftsfuehrer">Inhaber: ' + escapeHtml(meta.inhaber) + "</div>";
  }

  if (isVisited) {
    html +=
      '<div class="visited-badge">✓ ' +
      (meta.lastVisitConfirmed ? "Vom Kunden bestätigt" : "Besucht") +
      " am " +
      escapeHtml(formatDate(meta.lastVisitedAt)) +
      (meta.lastVisitNote ? ": " + escapeHtml(meta.lastVisitNote) : "") +
      "</div>";
  }
  if (meta.openTodo && meta.openTodo.text) {
    html +=
      '<div class="todo-badge">ToDo' +
      (meta.openTodo.dueDate ? " (Wiedervorlage " + escapeHtml(formatPlainDate(meta.openTodo.dueDate)) + ")" : "") +
      ": " +
      escapeHtml(meta.openTodo.text) +
      "</div>";
  }
  if (meta.financials) {
    const financialsHtml = buildFinancialsText(meta.financials);
    if (financialsHtml) html += '<div class="financials">' + financialsHtml + "</div>";
  }
  return html;
}

function buildTagsSection(meta) {
  const wrap = document.createElement("div");
  wrap.className = "tags-section";

  const pillRow = document.createElement("div");
  pillRow.className = "tags";
  wrap.appendChild(pillRow);

  const currentTags = Array.isArray(meta.tags) ? meta.tags.slice() : [];

  function renderPills() {
    pillRow.innerHTML = "";
    currentTags.forEach((tag) => {
      const pill = document.createElement("span");
      pill.className = "tag-pill";
      const label = document.createElement("span");
      label.textContent = tag;
      pill.appendChild(label);
      const remove = document.createElement("span");
      remove.className = "tag-remove";
      remove.textContent = "×";
      remove.title = "Tag entfernen";
      remove.addEventListener("click", async () => {
        try {
          await removeTag(meta.id, tag);
          const idx = currentTags.indexOf(tag);
          if (idx !== -1) currentTags.splice(idx, 1);
          meta.tags = currentTags.slice();
          renderPills();
        } catch (err) {
          alert("Konnte Tag nicht entfernen: " + err.message);
        }
      });
      pill.appendChild(remove);
      pillRow.appendChild(pill);
    });

    const remaining = TAG_OPTIONS.filter((t) => !currentTags.includes(t));
    if (remaining.length) {
      const addBtn = document.createElement("span");
      addBtn.className = "link-btn";
      addBtn.style.cursor = "pointer";
      addBtn.textContent = "+ Tag";
      addBtn.addEventListener("click", () => {
        populateSelect();
        form.classList.toggle("hidden");
      });
      pillRow.appendChild(addBtn);
    }
  }

  const form = document.createElement("div");
  form.className = "tag-add-form hidden";
  const select = document.createElement("select");
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "secondary small";
  saveBtn.textContent = "Hinzufügen";
  form.appendChild(select);
  form.appendChild(saveBtn);
  wrap.appendChild(form);

  function populateSelect() {
    select.innerHTML = "";
    TAG_OPTIONS.filter((t) => !currentTags.includes(t)).forEach((t) => {
      const opt = document.createElement("option");
      opt.value = t;
      opt.textContent = t;
      select.appendChild(opt);
    });
  }

  saveBtn.addEventListener("click", async () => {
    const tag = select.value;
    if (!tag) return;
    saveBtn.disabled = true;
    try {
      await addTag(meta.id, tag);
      if (!currentTags.includes(tag)) currentTags.push(tag);
      meta.tags = currentTags.slice();
      form.classList.add("hidden");
      renderPills();
    } catch (err) {
      alert("Konnte Tag nicht hinzufügen: " + err.message);
    } finally {
      saveBtn.disabled = false;
    }
  });

  renderPills();
  return wrap;
}

// ---------- Kunden-Suche ----------

const SEARCH_FIELDS = ["unternehmen", "ort", "strasse", "plz", "vertreter1", "vertreter2", "vertreter3", "inhaber"];
function telLink(tel) {
  const t = String(tel || "").replace(/[^\d+]/g, "");
  return t.length >= 5 ? "tel:" + t : "";
}

function onSearchInput() {
  state.searchLimit = 60;
  applySearchFiltersAndRender();
}

function onFilterChipClick(filter) {
  state.activeSearchFilter = filter;
  state.searchLimit = 60;
  applySearchFiltersAndRender();
}

// "Zuletzt angesehen": pro Person im Browser gemerkt (nur IDs + Zeitpunkt)
function recentKey() {
  return "gbvm-recent-" + (state.user ? state.user.uid : "x");
}
function loadRecent() {
  try {
    return JSON.parse(localStorage.getItem(recentKey()) || "[]");
  } catch (e) {
    return [];
  }
}
function rememberRecent(id) {
  try {
    const list = loadRecent().filter((r) => r.id !== id);
    list.unshift({ id, t: Date.now() });
    localStorage.setItem(recentKey(), JSON.stringify(list.slice(0, 40)));
  } catch (e) {
    /* privater Modus o. ae. - dann eben ohne */
  }
}

const SEARCH_FILTERS = {
  alle: () => true,
  zuletzt: () => true,
  wiedervorlage: (c) => {
    const today = new Date().toISOString().slice(0, 10);
    return (c.callback && c.callback.date && c.callback.date <= today) || (c.openTodo && c.openTodo.dueDate && c.openTodo.dueDate <= today);
  },
  termin: (c) => Boolean(c.nextAppointment && c.nextAppointment.date),
  neu: (c) => !c.lastCall && !c.lastVisitedAt && !c.nextAppointment && !c.membershipSigned,
  mitglied: (c) => Boolean(c.membershipSigned),
  kunde: (c) => Boolean(c.isMaklerKunde),
  todo: (c) => Boolean(c.openTodo && c.openTodo.text),
  abgewaehlt: () => true, // Liste kommt aus state.excludedCustomers
};

// Hausnummer-bewusster Vergleich ("Hauptstr. 2" vor "Hauptstr. 10")
function cmpText(a, b) {
  return String(a || "").localeCompare(String(b || ""), "de", { numeric: true, sensitivity: "base" });
}
const SEARCH_SORTS = {
  name: (a, b) => cmpText(a.unternehmen, b.unternehmen),
  ort: (a, b) => cmpText(a.ort, b.ort) || cmpText(a.strasse, b.strasse) || cmpText(a.unternehmen, b.unternehmen),
  plz: (a, b) => cmpText(a.plz, b.plz) || cmpText(a.strasse, b.strasse) || cmpText(a.unternehmen, b.unternehmen),
  strasse: (a, b) => cmpText(a.strasse, b.strasse) || cmpText(a.ort, b.ort) || cmpText(a.unternehmen, b.unternehmen),
};
function groupLabel(c, sort) {
  if (sort === "ort") return c.ort || "(ohne Ort)";
  if (sort === "plz") return (c.plz || "(ohne PLZ)") + (c.ort ? " " + c.ort : "");
  if (sort === "strasse") return ((c.strasse || "#").trim().charAt(0) || "#").toUpperCase();
  return ((c.unternehmen || "#").trim().charAt(0) || "#").toUpperCase();
}

function applySearchFiltersAndRender() {
  const filter = state.activeSearchFilter || "alle";
  els.filterChips.forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));
  const q = els.searchInput.value.trim().toLowerCase();
  let list = filter === "abgewaehlt" ? state.excludedCustomers.slice() : state.customers.filter(SEARCH_FILTERS[filter] || (() => true));
  if (q) list = list.filter((c) => SEARCH_FIELDS.some((f) => (c[f] || "").toLowerCase().includes(q)));
  if (filter === "zuletzt") {
    const order = new Map(loadRecent().map((r, i) => [r.id, i]));
    list = list.filter((c) => order.has(c.id)).sort((a, b) => order.get(a.id) - order.get(b.id));
  } else if (filter === "wiedervorlage" || filter === "termin") {
    const key = (c) => (filter === "termin" ? (c.nextAppointment || {}).date : (c.callback || {}).date || (c.openTodo || {}).dueDate) || "9999";
    list.sort((a, b) => key(a).localeCompare(key(b)));
  } else {
    list.sort(SEARCH_SORTS[state.searchSort] || SEARCH_SORTS.name);
  }
  state.lastSearchList = list;
  const labels = { alle: "Firmen", zuletzt: "zuletzt angesehen", wiedervorlage: "mit fälliger Wiedervorlage", termin: "mit offenem Termin", neu: "noch nicht kontaktiert", mitglied: "BdSt-Mitglieder", kunde: "Kunden", todo: "mit offenem ToDo", abgewaehlt: "von dir abgewählt" };
  els.searchCount.textContent = list.length + " " + (filter === "alle" ? (list.length === 1 ? "Firma" : "Firmen") : labels[filter]) + (q ? " für „" + els.searchInput.value.trim() + "“" : "");
  const grouped = !["zuletzt", "wiedervorlage", "termin"].includes(filter);
  renderSearchResults(list.slice(0, state.searchLimit), list.length, grouped);
  els.searchSelectAll.checked = list.length > 0 && list.every((c) => state.selected.has(c.id));
  updateSelectionBar();
  els.searchMore.classList.toggle("hidden", list.length <= state.searchLimit);
  els.searchMore.textContent = "Weitere anzeigen (" + (list.length - Math.min(list.length, state.searchLimit)) + " übrig)";
}

function renderSearchResults(results, totalCount, withLetters) {
  els.searchResults.innerHTML = "";
  if (!results.length) {
    els.searchResults.classList.add("hidden");
    els.searchEmpty.classList.remove("hidden");
    return;
  }
  els.searchEmpty.classList.add("hidden");
  els.searchResults.classList.remove("hidden");

  let lastLetter = null;
  results.forEach((meta) => {
    if (withLetters) {
      const letter = groupLabel(meta, state.searchSort);
      if (letter !== lastLetter) {
        lastLetter = letter;
        const h = document.createElement("li");
        h.className = "search-letter";
        h.textContent = letter;
        els.searchResults.appendChild(h);
      }
    }
    const li = document.createElement("li");
    li.className = "search-result" + (state.selected.has(meta.id) ? " selected" : "");

    const pick = document.createElement("label");
    pick.className = "search-pick";
    pick.title = "Auswählen";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = state.selected.has(meta.id);
    cb.setAttribute("aria-label", "Auswählen: " + (meta.unternehmen || ""));
    cb.addEventListener("change", () => {
      if (cb.checked) state.selected.add(meta.id);
      else state.selected.delete(meta.id);
      li.classList.toggle("selected", cb.checked);
      els.searchSelectAll.checked = state.lastSearchList.length > 0 && state.lastSearchList.every((c) => state.selected.has(c.id));
      updateSelectionBar();
    });
    pick.appendChild(cb);
    li.appendChild(pick);

    const summary = document.createElement("div");
    summary.className = "search-result-summary";
    const isVisited = Boolean(meta.lastVisitedAt);
    const addrLine = [meta.strasse, [meta.plz, meta.ort].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    summary.innerHTML =
      '<span class="stop-index' +
      (isVisited ? " visited" : "") +
      '">' +
      (isVisited ? "✓" : "") +
      "</span>" +
      '<div><div class="company">' +
      escapeHtml(meta.unternehmen) +
      '</div><div class="address">' +
      escapeHtml(addrLine) +
      "</div>" +
      firmStatusHtml(meta) +
      "</div>";
    li.appendChild(summary);

    summary.addEventListener("click", () => openCustomerPage(meta.id));
    const tel = telLink(meta.telefon);
    if (tel) {
      const a = document.createElement("a");
      a.className = "search-call";
      a.href = tel;
      a.title = "Anrufen: " + meta.telefon;
      a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg><span>Anrufen</span>';
      li.appendChild(a);
    }

    els.searchResults.appendChild(li);
  });


}

// Kleines Label+Eingabefeld-Paar fuer das Besuchsformular (Besuch am /
// Gesprochen mit / Gesprächsnotizen / ToDo / Wiedervorlage am).
function buildLabeledField(labelText, type, placeholder) {
  const wrap = document.createElement("label");
  wrap.className = "visit-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  wrap.appendChild(span);
  const input = type === "textarea" ? document.createElement("textarea") : document.createElement("input");
  if (type === "textarea") {
    input.rows = 2;
  } else {
    input.type = type;
  }
  if (placeholder) input.placeholder = placeholder;
  wrap.appendChild(input);
  return { wrap, input };
}

function todayIsoDate() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function buildVisitControls(meta) {
  const wrap = document.createElement("div");
  wrap.className = "visit-controls";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "link-btn";
  toggleBtn.textContent = "Besuch eintragen";
  wrap.appendChild(toggleBtn);

  const historyBtn = document.createElement("button");
  historyBtn.type = "button";
  historyBtn.className = "link-btn";
  historyBtn.textContent = "Verlauf anzeigen";
  wrap.appendChild(historyBtn);

  const form = document.createElement("div");
  form.className = "visit-form hidden";

  const dateField = buildLabeledField("Besuch am", "date");
  const withField = buildLabeledField("Gesprochen mit", "text", "Name der Ansprechperson");
  const noteField = buildLabeledField("Gesprächsnotizen", "textarea", "z. B. Gesprächsinhalt");
  const todoField = buildLabeledField("ToDo", "text", "z. B. Unterlagen nachreichen (optional)");
  const todoDateField = buildLabeledField("Wiedervorlage am", "date");
  form.appendChild(dateField.wrap);
  form.appendChild(withField.wrap);
  form.appendChild(noteField.wrap);
  form.appendChild(todoField.wrap);
  form.appendChild(todoDateField.wrap);

  const actions = document.createElement("div");
  actions.className = "visit-form-actions";

  const selfReportBtn = document.createElement("button");
  selfReportBtn.type = "button";
  selfReportBtn.className = "secondary small";
  selfReportBtn.textContent = "Besuch selbst eintragen";
  actions.appendChild(selfReportBtn);

  const confirmOpenBtn = document.createElement("button");
  confirmOpenBtn.type = "button";
  confirmOpenBtn.className = "primary small";
  confirmOpenBtn.textContent = "Vom Kunden bestätigen lassen";
  actions.appendChild(confirmOpenBtn);

  form.appendChild(actions);
  const formHint = document.createElement("p");
  formHint.className = "hint";
  formHint.textContent = "„Besuch selbst eintragen“ reicht. „Vom Kunden bestätigen lassen“ zusätzlich, wenn der Kunde den Besuch direkt auf deinem Handy bestätigen soll.";
  form.appendChild(formHint);
  wrap.appendChild(form);

  const historyBox = document.createElement("div");
  historyBox.className = "visit-history hidden";
  wrap.appendChild(historyBox);

  function resetForm() {
    dateField.input.value = "";
    withField.input.value = "";
    noteField.input.value = "";
    todoField.input.value = "";
    todoDateField.input.value = "";
  }

  function collectDetails() {
    return {
      visitedAt: dateField.input.value || todayIsoDate(),
      visitedWith: withField.input.value.trim(),
      note: noteField.input.value.trim(),
      todoText: todoField.input.value.trim(),
      todoDueDate: todoDateField.input.value || null,
    };
  }

  toggleBtn.addEventListener("click", () => {
    if (form.classList.contains("hidden") && !dateField.input.value) dateField.input.value = todayIsoDate();
    form.classList.toggle("hidden");
  });

  confirmOpenBtn.addEventListener("click", () => {
    openConfirmOverlay(meta, collectDetails());
    form.classList.add("hidden");
    resetForm();
  });

  selfReportBtn.addEventListener("click", () => {
    startSelfReportVisit(meta, collectDetails());
    form.classList.add("hidden");
    resetForm();
  });

  historyBtn.addEventListener("click", async () => {
    const willShow = historyBox.classList.contains("hidden");
    if (!willShow) {
      historyBox.classList.add("hidden");
      return;
    }
    historyBox.textContent = "Lade …";
    historyBox.classList.remove("hidden");
    try {
      const visits = await getVisits(meta.id);
      if (!visits.length) {
        historyBox.textContent = "Noch keine Besuche eingetragen.";
        return;
      }
      historyBox.innerHTML = "";
      const ul = document.createElement("ul");
      visits.forEach((v) => {
        const li = document.createElement("li");
        const bits = [formatDate(v.visitedAt)];
        if (v.confirmedByCustomer) bits.push("✓ vom Kunden bestätigt");
        bits.push("– " + (v.byName || "?"));
        if (v.visitedWith) bits.push("(mit " + v.visitedWith + ")");
        li.textContent = bits.join(" ") + (v.note ? ": " + v.note : "");
        ul.appendChild(li);
      });
      historyBox.appendChild(ul);
    } catch (err) {
      historyBox.textContent = "Fehler beim Laden: " + err.message;
    }
  });

  return wrap;
}

function renderMapsLinks(r) {
  els.mapsLinks.innerHTML = "";
  els.mapsLinks.classList.add("hidden");

  const stops = r.orderedPoints.map((p, i) => {
    const meta = r.orderedMeta[i];
    return {
      label:
        meta && meta.waypoint
          ? meta.label
          : meta
          ? meta.unternehmen + ", " + meta.strasse + ", " + [meta.plz, meta.ort].filter(Boolean).join(" ")
          : "Mein Standort",
      lat: p.lat,
      lon: p.lon,
    };
  });
  if (r.closed) stops.push(stops[0]);

  const chunks = [];
  let i = 0;
  while (i < stops.length - 1) {
    const end = Math.min(i + GOOGLE_MAPS_CHUNK - 1, stops.length - 1);
    chunks.push(stops.slice(i, end + 1));
    i = end;
  }

  chunks.forEach((chunk, idx) => {
    const origin = chunk[0];
    const destination = chunk[chunk.length - 1];
    const waypoints = chunk.slice(1, -1);
    let url =
      "https://www.google.com/maps/dir/?api=1&travelmode=driving" +
      "&origin=" +
      encodeURIComponent(origin.lat + "," + origin.lon) +
      "&destination=" +
      encodeURIComponent(destination.lat + "," + destination.lon);
    if (waypoints.length) {
      url += "&waypoints=" + waypoints.map((w) => encodeURIComponent(w.lat + "," + w.lon)).join("|");
    }
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent =
      chunks.length > 1
        ? "Teil " + (idx + 1) + " von " + chunks.length + " in Google Maps öffnen (" + chunk.length + " Orte)"
        : "Route in Google Maps öffnen (" + chunk.length + " Orte)";
    els.mapsLinks.appendChild(a);
  });

  if (chunks.length > 1) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Google Maps erlaubt nur " + GOOGLE_MAPS_CHUNK + " Orte pro Link – die Tour wurde daher in " + chunks.length + " aufeinanderfolgende Abschnitte aufgeteilt.";
    els.mapsLinks.appendChild(hint);
  }
}

// ---------- Besuch vom Kunden bestätigen lassen ----------

function resetYesNoToggles() {
  els.yesnoToggles.forEach((toggle) => {
    toggle.querySelectorAll(".yesno-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.value === "false");
    });
  });
  els.consultationDatetime.classList.add("hidden");
  els.consultationDate.value = "";
  els.consultationTime.value = "";
  els.provisionAmountField.classList.add("hidden");
  els.provisionAmount.value = "";
}

function openConfirmOverlay(meta, details) {
  state.pendingConfirm = { customerId: meta.id, meta, details, visitId: null };
  els.confirmCompany.textContent = meta.unternehmen;
  els.confirmStepVisit.classList.remove("hidden");
  els.confirmStepOutcome.classList.add("hidden");
  resetYesNoToggles();
  els.confirmOverlay.classList.remove("hidden");
}

function closeConfirmOverlay() {
  state.pendingConfirm = null;
  els.confirmOverlay.classList.add("hidden");
}

async function startSelfReportVisit(meta, details) {
  state.pendingConfirm = { customerId: meta.id, meta, details, visitId: null };
  try {
    const visitId = await addVisit(meta.id, { ...details, byUid: state.user.uid, byName: state.user.email, confirmedByCustomer: false });
    state.pendingConfirm.visitId = visitId;
    els.confirmCompany2.textContent = meta.unternehmen;
    resetYesNoToggles();
    els.confirmStepVisit.classList.add("hidden");
    els.confirmStepOutcome.classList.remove("hidden");
    els.confirmOverlay.classList.remove("hidden");
  } catch (err) {
    alert("Konnte Besuch nicht eintragen: " + err.message);
    state.pendingConfirm = null;
  }
}

async function onConfirmVisitClick() {
  if (!state.pendingConfirm) return;
  const { customerId, details } = state.pendingConfirm;
  els.confirmBtn.disabled = true;
  try {
    const visitId = await addVisit(customerId, { ...details, byUid: state.user.uid, byName: state.user.email, confirmedByCustomer: true });
    state.pendingConfirm.visitId = visitId;
    els.confirmCompany2.textContent = state.pendingConfirm.meta.unternehmen;
    els.confirmStepVisit.classList.add("hidden");
    els.confirmStepOutcome.classList.remove("hidden");
  } catch (err) {
    alert("Konnte Besuch nicht bestätigen: " + err.message);
  } finally {
    els.confirmBtn.disabled = false;
  }
}

function onYesNoClick(toggle, btn) {
  toggle.querySelectorAll(".yesno-btn").forEach((b) => b.classList.toggle("active", b === btn));
  if (toggle.dataset.field === "consultation") {
    els.consultationDatetime.classList.toggle("hidden", btn.dataset.value !== "true");
  }
  if (toggle.dataset.field === "membership" || toggle.dataset.field === "consultation") {
    updateProvisionField();
  }
}

// Provision wird direkt beim Speichern des Besuchsergebnisses verbucht -
// kein spaeterer Schritt fuer den vereinbarten Termin noetig. Der
// Vorschlagsbetrag richtet sich nach der Kombination aus beiden Toggles,
// bleibt aber editierbar.
function updateProvisionField() {
  const membership = yesNoValue("membership");
  const consultation = yesNoValue("consultation");
  if (!membership && !consultation) {
    els.provisionAmountField.classList.add("hidden");
    return;
  }
  els.provisionAmountField.classList.remove("hidden");
  els.provisionAmount.value = membership && consultation ? CONSULT_YES_AMOUNT : membership ? MEMBERSHIP_DEFAULT_AMOUNT : CONSULT_NO_AMOUNT;
}

function yesNoValue(field) {
  const toggle = document.querySelector('.yesno-toggle[data-field="' + field + '"]');
  const active = toggle.querySelector(".yesno-btn.active");
  return active ? active.dataset.value === "true" : false;
}

async function onOutcomeSaveClick() {
  if (!state.pendingConfirm || !state.pendingConfirm.visitId) return;
  const { customerId, visitId } = state.pendingConfirm;
  const membershipSigned = yesNoValue("membership");
  const consultationRequested = yesNoValue("consultation");
  let consultationAt = null;
  if (consultationRequested && els.consultationDate.value) {
    consultationAt = els.consultationDate.value + "T" + (els.consultationTime.value || "00:00") + ":00";
  }
  let provisionAmount = 0;
  if (membershipSigned || consultationRequested) {
    provisionAmount = parseFloat(String(els.provisionAmount.value).replace(",", ".")) || 0;
  }
  els.outcomeSaveBtn.disabled = true;
  try {
    await updateVisitOutcome(customerId, visitId, { membershipSigned, consultationRequested, consultationAt, provisionAmount });
    closeConfirmOverlay();
    refreshDashboard();
  } catch (err) {
    alert("Konnte Angaben nicht speichern: " + err.message);
  } finally {
    els.outcomeSaveBtn.disabled = false;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}


// ---------- Firmen ohne Umsatzdaten (nur Admin) ----------
let finMissing = [];
async function onFinCheckClick() {
  const btn = document.getElementById("fin-check-btn");
  const status = document.getElementById("fin-check-status");
  const csvBtn = document.getElementById("fin-csv-btn");
  btn.disabled = true;
  csvBtn.classList.add("hidden");
  try {
    const firms = await getAllCustomers();
    finMissing = [];
    let done = 0;
    for (const f of firms) {
      let fin = null;
      try {
        fin = await getFinancials(f.id);
      } catch (e) {
        fin = null;
      }
      const has = fin && ["umsatz", "gewinn", "bilanzsumme"].some((k) => typeof fin[k] === "number");
      if (!has) finMissing.push(f);
      done++;
      if (done % 20 === 0) status.textContent = "Prüfe … " + done + "/" + firms.length;
    }
    status.textContent = finMissing.length + " von " + firms.length + " Firmen ohne Umsatz/Gewinn/Bilanzsumme.";
    csvBtn.classList.toggle("hidden", !finMissing.length);
  } catch (err) {
    status.textContent = "Fehler: " + err.message;
  } finally {
    btn.disabled = false;
  }
}

function onFinCsvClick() {
  const esc = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
  const rows = [["Name", "Straße", "PLZ", "Ort", "HR Amtsgericht", "Register-ID", "Telefon"].map(esc).join(";")];
  finMissing
    .slice()
    .sort((a, b) => (a.unternehmen || "").localeCompare(b.unternehmen || "", "de"))
    .forEach((f) => rows.push([f.unternehmen, f.strasse, f.plz, f.ort, f.registerGericht, f.registerId, f.telefon].map(esc).join(";")));
  const blob = new Blob(["\uFEFF" + rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "firmen-ohne-umsatzdaten.csv";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}


// ---------- Auswahl in der Suche: drucken, abwaehlen, wieder aufnehmen ----------

function selectedFirms() {
  const byId = new Map(state.allCustomers.map((c) => [c.id, c]));
  return Array.from(state.selected).map((id) => byId.get(id)).filter(Boolean);
}

function updateSelectionBar() {
  const n = state.selected.size;
  els.selectionBar.classList.toggle("hidden", n === 0);
  els.selectionCount.textContent = n + (n === 1 ? " Firma ausgewählt" : " Firmen ausgewählt");
  const inExcluded = state.activeSearchFilter === "abgewaehlt";
  els.selExclude.classList.toggle("hidden", inExcluded);
  els.selRestore.classList.toggle("hidden", !inExcluded);
}

// Druck/PDF der ausgewaehlten Firmen - fuer alle Nutzer. Ohne
// Finanzkennzahlen; mit Eigentumshinweis auf jeder Liste.
function printSelection() {
  const sortFn = SEARCH_SORTS[state.searchSort] || SEARCH_SORTS.name;
  const firms = selectedFirms().sort(sortFn);
  if (!firms.length) return;
  const sortLabel = els.searchSort.options[els.searchSort.selectedIndex].textContent;
  const notice =
    '<div class="print-notice"><strong>Vertrauliche Geschäftsdaten – Eigentum der G.B.V.M. GmbH.</strong> ' +
    "Nutzung ausschließlich für vertriebliche Zwecke in Zusammenarbeit mit der G.B.V.M. GmbH. Weitergabe, Vervielfältigung und " +
    "Nutzung für eigene oder fremde Zwecke sind untersagt; Zuwiderhandlungen werden zivil- und strafrechtlich verfolgt.</div>";
  let html =
    '<header class="print-head"><img src="assets/gbvm-logo-nachtblau.svg" alt="G.B.V.M. GmbH"><div>' +
    "<h1>Firmenliste – " + firms.length + (firms.length === 1 ? " Firma" : " Firmen") + "</h1>" +
    "<p>Erstellt am " + escapeHtml(new Date().toLocaleDateString("de-DE")) + " von " + escapeHtml(state.user.name || state.user.email) +
    " · sortiert: " + escapeHtml(sortLabel) + "</p></div></header>" + notice + '<ol class="print-list">';
  let lastGroup = null;
  firms.forEach((c) => {
    const g = state.searchSort === "name" ? null : groupLabel(c, state.searchSort);
    if (g && g !== lastGroup) {
      lastGroup = g;
      html += '<li class="print-group">' + escapeHtml(g) + "</li>";
    }
    const addr = [c.strasse, [c.plz, c.ort].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const people = [c.vertreter1, c.vertreter2, c.vertreter3].filter(Boolean);
    if (!people.length && c.inhaber) people.push(c.inhaber);
    const status = [];
    if (c.membershipSigned) status.push("BdSt-Mitglied");
    if (c.isMaklerKunde) status.push("Kunde" + (c.sparten && c.sparten.length ? " (" + c.sparten.join(", ") + ")" : ""));
    if (c.nextAppointment && c.nextAppointment.date) status.push("Termin " + formatPlainDate(c.nextAppointment.date) + (c.nextAppointment.forName ? " · " + c.nextAppointment.forName : ""));
    if (c.lastVisitedAt) status.push("Besucht " + formatDate(c.lastVisitedAt));
    if (c.lastCall) status.push("Angerufen " + formatDate(c.lastCall.at));
    html +=
      '<li class="print-firm"><div class="pf-name">' + escapeHtml(c.unternehmen) + "</div>" +
      '<div class="pf-row">' + escapeHtml(addr) + "</div>" +
      (c.telefon || c.email ? '<div class="pf-row">' + escapeHtml([c.telefon ? "Tel. " + c.telefon : "", c.email || ""].filter(Boolean).join(" · ")) + "</div>" : "") +
      (people.length ? '<div class="pf-row">Geschäftsführer/Inhaber: ' + escapeHtml(people.join(" | ")) + "</div>" : "") +
      (status.length ? '<div class="pf-row pf-status">' + escapeHtml(status.join(" · ")) + "</div>" : "") +
      '<div class="pf-notes">Notizen: ________________________________________________</div></li>';
  });
  html += "</ol>" + notice;
  els.selectionPrint.innerHTML = html;

  // Nur diese Liste drucken - auch fuer Kolleg:innen (sonst ist Drucken gesperrt)
  const hadNoPrint = document.body.classList.contains("no-print");
  document.body.classList.remove("no-print");
  document.body.classList.add("printing-selection");
  const done = () => {
    document.body.classList.remove("printing-selection");
    if (hadNoPrint) document.body.classList.add("no-print");
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  // Logo laden lassen, dann Druckdialog
  setTimeout(() => {
    window.print();
    setTimeout(done, 1000);
  }, 300);
}

function openExcludeDialog(firms) {
  if (!firms.length) return;
  state.excludeTargets = firms.map((f) => f.id);
  state.excludeReason = null;
  document.querySelectorAll("#exclude-reasons .choice-btn").forEach((x) => x.classList.remove("active"));
  document.getElementById("exclude-note").value = "";
  document.getElementById("exclude-text").textContent =
    (firms.length === 1 ? "„" + firms[0].unternehmen + "“ wird" : firms.length + " Firmen werden") +
    " für dich ausgeblendet (Suche, Tour, Anrufliste). Die Daten bleiben vollständig erhalten; " +
    "über den Filter „Abgewählt“ kannst du sie jederzeit wieder aufnehmen.";
  els.excludeOverlay.classList.remove("hidden");
}

async function onExcludeConfirm() {
  if (!state.excludeReason) {
    document.getElementById("exclude-text").textContent = "Bitte zuerst einen Grund wählen.";
    return;
  }
  const note = document.getElementById("exclude-note").value.trim();
  const reason = state.excludeReason + (note ? ": " + note : "");
  const ids = state.excludeTargets || [];
  const btn = document.getElementById("exclude-confirm");
  btn.disabled = true;
  try {
    await excludeFirms(ids, { uid: state.user.uid, name: state.user.name || state.user.email, reason });
    ids.forEach((id) => state.selected.delete(id));
    els.excludeOverlay.classList.add("hidden");
    toast(ids.length + (ids.length === 1 ? " Firma" : " Firmen") + " abgewählt (" + state.excludeReason + "). Wiederherstellen über den Filter „Abgewählt“.");
    if (currentView() === "firma") closeCustomerPage();
  } catch (err) {
    document.getElementById("exclude-text").textContent = "Fehler: " + err.message;
  } finally {
    btn.disabled = false;
  }
}

async function onRestoreSelected() {
  const ids = Array.from(state.selected);
  if (!ids.length) return;
  els.selRestore.disabled = true;
  try {
    await restoreFirms(ids, state.user.uid);
    state.selected.clear();
    toast(ids.length + (ids.length === 1 ? " Firma" : " Firmen") + " wieder aufgenommen.");
  } catch (err) {
    toast("Fehler: " + err.message);
  } finally {
    els.selRestore.disabled = false;
  }
}
