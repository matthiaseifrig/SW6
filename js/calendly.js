// Buchungslink (Calendly) mit UTM-Kennung je Partner.
//
// Alle Termine laufen ueber EINEN Calendly-Link: den des Admins (Feld
// "calendlyUrl" an seinem Benutzer, gesetzt unter "Benutzer"). Jede Person
// im Team bekommt daraus ihren eigenen Link mit UTM-Parametern, damit in
// Calendly zu sehen ist, wer den Termin gebracht hat (Calendly: Kalender ->
// Filter -> "Tracking IDs"; CSV-Export).
//
// Calendly kennt genau fuenf UTM-Werte, je hoechstens 255 Zeichen:
//   utm_source   = Kennung der Person (z. B. "walter-fischer"; unter
//                  "Benutzer" aenderbar, Standard: aus dem Namen)
//   utm_medium   = Weg: signatur, email, whatsapp, sms, qr, crm, link
//   utm_campaign = "gbvm-partner"
//   utm_content  = Firma (Name als Kennung), wenn der Link fuer eine Firma ist
//   utm_term     = Funktion der Person (presales, werber, makler)
// Dazu Vorausfuellen (Calendly): name, email.

export const UTM_CAMPAIGN = "gbvm-partner";

let ctx = null;
let usersCache = null;

export function initCalendly(context) {
  ctx = context;
}

export function resetCalendlyCache() {
  usersCache = null;
}

async function users() {
  if (!usersCache) usersCache = await ctx.listUsers();
  return usersCache;
}

export function slug(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

// utm_source einer Person
export function partnerSource(u) {
  return slug(u.utmSource) || slug(u.name) || slug((u.email || "").split("@")[0]) || "partner";
}

export function isCalendlyUrl(s) {
  return /^https:\/\/(www\.)?calendly\.com\/[^\s?#]+/i.test(String(s || "").trim());
}

// Link zusammensetzen; vorhandene Parameter im Basis-Link bleiben erhalten,
// UTM-Werte werden ersetzt.
// Leerzeichen als %20 (so verlangt es Calendly), nicht als "+".
export function buildLink(base, { source, medium, content, term, name, email } = {}) {
  const u = new URL(String(base).trim());
  const params = [];
  u.searchParams.forEach((v, k) => {
    if (!/^utm_|^name$|^email$/.test(k)) params.push([k, v]);
  });
  const add = (k, v, max) => {
    if (v) params.push([k, String(v).slice(0, max || 255)]);
  };
  add("utm_source", source);
  add("utm_medium", medium);
  add("utm_campaign", UTM_CAMPAIGN);
  add("utm_content", content);
  add("utm_term", term);
  add("name", name, 200);
  add("email", email, 200);
  u.search = "";
  const q = params.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
  return u.toString() + (q ? "?" + q : "");
}

// Calendly-Link des Admins und eigene Kennung
async function linkContext() {
  const list = await users();
  const owner = list.find((u) => u.role === "owner" && isCalendlyUrl(u.calendlyUrl));
  const meUid = ctx.state.user.uid;
  const me = list.find((u) => u.uid === meUid) || { uid: meUid, name: ctx.state.user.name, email: ctx.state.user.email };
  return {
    base: owner ? owner.calendlyUrl.trim() : "",
    hostName: owner ? owner.name || "" : "",
    me,
    source: partnerSource(me),
    term: (ctx.state.functions || [])[0] || (ctx.state.role === "owner" ? "admin" : ""),
  };
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function button(label, cls, onClick) {
  const b = el("button", cls, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    ctx.toast((what || "Link") + " kopiert. Jetzt einfügen, wo du ihn brauchst.");
  } catch (e) {
    window.prompt("Zum Kopieren markieren und Strg+C drücken:", text);
  }
}

function qrSvg(text, cell) {
  try {
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: cell || 5, margin: 2 });
  } catch (e) {
    return "";
  }
}

function noLinkHint(box) {
  box.appendChild(
    el(
      "p",
      "hint",
      ctx.state.role === "owner"
        ? "Noch kein Calendly-Link hinterlegt. Bitte unter „Benutzer“ bei deinem eigenen Eintrag den Calendly-Link eintragen."
        : "Der Buchungslink ist noch nicht eingerichtet. Bitte bei Matthias Eifrig melden."
    )
  );
}

function mailText(hostName, link, myName, contact) {
  const hello = contact ? "Guten Tag " + contact + "," : "Guten Tag,";
  return (
    hello + "\n\nwie besprochen können Sie sich hier selbst einen passenden Termin" + (hostName ? " mit " + hostName : "") +
    " aussuchen:\n" + link + "\n\nViele Grüße\n" + (myName || "")
  );
}

// ---------- Ansicht "Mein Buchungslink" ----------

export async function renderTerminlinkView() {
  const body = document.getElementById("terminlink-body");
  if (!body) return;
  body.innerHTML = '<p class="hint">Lade …</p>';
  let c;
  try {
    c = await linkContext();
  } catch (err) {
    body.innerHTML = "";
    body.appendChild(el("p", "hint", "Fehler beim Laden: " + err.message));
    return;
  }
  body.innerHTML = "";
  if (!c.base) return noLinkHint(body);

  const intro = el("p", "", "Das ist dein persönlicher Link zum Kalender" + (c.hostName ? " von " + c.hostName : "") +
    ". Er enthält deine Kennung „" + c.source + "“. So sieht man in Calendly bei jedem gebuchten Termin, dass er von dir kommt.");
  body.appendChild(intro);

  const make = (medium) => buildLink(c.base, { source: c.source, medium, term: c.term });
  const rows = [
    ["E-Mail-Signatur", "signatur", "Für deine Signatur unter jeder E-Mail."],
    ["Link zum Weitergeben", "link", "Für WhatsApp-Status, LinkedIn, Xing oder eine Nachricht."],
  ];
  rows.forEach(([title, medium, hint]) => {
    const link = make(medium);
    const card = el("div", "cal-card");
    card.appendChild(el("h3", "", title));
    card.appendChild(el("p", "hint", hint));
    const code = el("code", "cal-link", link);
    card.appendChild(code);
    const act = el("div", "cal-actions");
    act.appendChild(button("Link kopieren", "primary", () => copy(link)));
    act.appendChild(button("Testen", "secondary", () => window.open(link, "_blank", "noopener")));
    card.appendChild(act);
    body.appendChild(card);
  });

  // QR-Code fuer Visitenkarte, Flyer, Besuch vor Ort
  const qrLink = make("qr");
  const qrCard = el("div", "cal-card");
  qrCard.appendChild(el("h3", "", "QR-Code"));
  qrCard.appendChild(el("p", "hint", "Für Visitenkarte, Flyer oder zum Zeigen beim Besuch: Der Unternehmer scannt mit dem Handy und bucht selbst."));
  const qrBox = el("div", "cal-qr");
  qrBox.innerHTML = qrSvg(qrLink, 6);
  qrCard.appendChild(qrBox);
  const qrAct = el("div", "cal-actions");
  qrAct.appendChild(button("QR-Code speichern", "secondary", () => downloadSvg(qrBox.innerHTML, "buchungslink-" + c.source + ".svg")));
  qrCard.appendChild(qrAct);
  body.appendChild(qrCard);

  // Signatur-Vorlage
  const sig =
    "Termin vereinbaren: " + make("signatur");
  const sigCard = el("div", "cal-card");
  sigCard.appendChild(el("h3", "", "Textzeile für die Signatur"));
  sigCard.appendChild(el("code", "cal-link", sig));
  const sigAct = el("div", "cal-actions");
  sigAct.appendChild(button("Zeile kopieren", "secondary", () => copy(sig, "Zeile")));
  sigCard.appendChild(sigAct);
  body.appendChild(sigCard);

  body.appendChild(el("p", "hint", "Tipp: Für eine bestimmte Firma gibt es auf der Firmenseite den Knopf „Buchungslink senden“. Dann steht zusätzlich die Firma im Link."));

  // Admin: Links aller Personen
  if (ctx.state.role === "owner") {
    const list = (await users()).slice().sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || "", "de"));
    const card = el("div", "cal-card");
    card.appendChild(el("h3", "", "Links aller Personen (nur für dich)"));
    card.appendChild(el("p", "hint", "In Calendly: Kalender → Filter → „Tracking IDs“ → Kennung eingeben. Ändern kannst du die Kennung unter „Benutzer“."));
    const tbl = el("table", "cal-table");
    tbl.innerHTML = "<thead><tr><th>Person</th><th>Kennung (utm_source)</th><th></th></tr></thead>";
    const tb = el("tbody");
    list.forEach((u) => {
      const tr = el("tr");
      const fn = (u.functions || [])[0] || (u.role === "owner" ? "admin" : "");
      const link = buildLink(c.base, { source: partnerSource(u), medium: "signatur", term: fn });
      tr.appendChild(el("td", "", u.name || u.email || u.uid));
      tr.appendChild(el("td", "", partnerSource(u)));
      const td = el("td");
      td.appendChild(button("Link kopieren", "secondary", () => copy(link)));
      tr.appendChild(td);
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    const wrap = el("div", "table-scroll");
    wrap.appendChild(tbl);
    card.appendChild(wrap);
    body.appendChild(card);
  }
}

function downloadSvg(svg, name) {
  if (!svg) return;
  const blob = new Blob([svg], { type: "image/svg+xml" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

// ---------- Dialog "Buchungslink senden" (Firmenseite, Anrufen) ----------

export async function openSendDialog(firm, { contact } = {}) {
  const overlay = document.getElementById("cal-overlay");
  const box = document.getElementById("cal-box");
  if (!overlay || !box) return;
  box.innerHTML = '<p class="hint">Lade …</p>';
  overlay.classList.remove("hidden");
  const close = () => overlay.classList.add("hidden");
  let c;
  try {
    c = await linkContext();
  } catch (err) {
    box.innerHTML = "";
    box.appendChild(el("p", "hint", "Fehler beim Laden: " + err.message));
    box.appendChild(button("Schließen", "link-btn", close));
    return;
  }
  box.innerHTML = "";
  box.appendChild(el("h3", "", "Buchungslink senden"));
  if (!c.base) {
    noLinkHint(box);
    box.appendChild(button("Schließen", "link-btn", close));
    return;
  }
  const person = contact || [firm.vertreter1, firm.inhaber].filter(Boolean)[0] || "";
  const myName = c.me.name || ctx.state.user.name || "";
  const link = (medium) =>
    buildLink(c.base, { source: c.source, medium, content: slug(firm.unternehmen) || firm.id, term: c.term, name: person, email: firm.email || "" });
  box.appendChild(
    el("p", "hint", "Für " + (firm.unternehmen || "diese Firma") + ". Der Kunde sucht sich selbst eine Zeit" + (c.hostName ? " bei " + c.hostName : "") + " aus. Der Termin wird dir zugerechnet (Kennung „" + c.source + "“).")
  );
  const grid = el("div", "cal-send");
  const subject = "Terminvorschlag – G.B.V.M. GmbH";
  const mail = () => {
    const l = link("email");
    location.href = "mailto:" + encodeURIComponent(firm.email || "") + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(mailText(c.hostName, l, myName, person));
  };
  grid.appendChild(button("Per E-Mail", "primary big-btn", mail));
  grid.appendChild(
    button("Per WhatsApp", "secondary big-btn", () => {
      window.open("https://wa.me/?text=" + encodeURIComponent(mailText(c.hostName, link("whatsapp"), myName, person)), "_blank", "noopener");
    })
  );
  grid.appendChild(
    button("Per SMS", "secondary big-btn", () => {
      location.href = "sms:" + (firm.telefon || "").replace(/[^\d+]/g, "") + "?body=" + encodeURIComponent(mailText(c.hostName, link("sms"), myName, person));
    })
  );
  grid.appendChild(button("Link kopieren", "secondary big-btn", () => copy(link("link"))));
  grid.appendChild(button("Jetzt im Kalender buchen", "secondary big-btn", () => window.open(link("crm"), "_blank", "noopener")));
  box.appendChild(grid);

  const qrWrap = el("details", "cal-qr-details");
  qrWrap.appendChild(el("summary", "", "QR-Code zeigen (Kunde scannt beim Besuch)"));
  const qrBox = el("div", "cal-qr");
  qrBox.innerHTML = qrSvg(link("qr"), 5);
  qrWrap.appendChild(qrBox);
  box.appendChild(qrWrap);

  const actions = el("div", "call-subform-actions");
  actions.appendChild(button("Schließen", "link-btn", close));
  box.appendChild(actions);
}

export function initCalendlyOverlay() {
  const overlay = document.getElementById("cal-overlay");
  if (!overlay) return;
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) overlay.classList.add("hidden");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") overlay.classList.add("hidden");
  });
}
