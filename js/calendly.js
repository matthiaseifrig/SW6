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

// Link zur Seite "Termin-Knopf" (termin.html) fuer eine Person. Braucht keine
// Anmeldung; der Calendly-Pfad steht mit im Link.
export function handyLink(base, u) {
  const path = new URL(base).pathname.replace(/^\/+|\/+$/g, "");
  const fn = (u.functions || [])[0] || (u.role === "owner" ? "admin" : "");
  const t = new URL("termin.html", location.href);
  t.search = "";
  t.hash = "";
  const q = [["c", path], ["p", partnerSource(u)]];
  if (fn) q.push(["t", fn]);
  if (u.name) q.push(["n", u.name]);
  return t.toString() + "?" + q.map(([k, v]) => k + "=" + encodeURIComponent(v).replace(/%2F/g, "/")).join("&");
}

function isPhone() {
  return window.matchMedia("(pointer: coarse)").matches && window.innerWidth < 900;
}

function bigButton(label, onClick, cls) {
  const b = button(label, "cal-big " + (cls || "gold"), onClick);
  return b;
}

function noLinkHint(box) {
  box.appendChild(
    el(
      "p",
      "hint",
      ctx.state.role === "owner"
        ? "Noch kein Calendly-Link hinterlegt. Bitte unter „Benutzer“ bei deinem eigenen Eintrag den Calendly-Link eintragen."
        : "Der Kalender ist noch nicht eingerichtet. Bitte bei Matthias Eifrig melden."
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

// ---------- Ansicht "Termin im Kalender" ----------
// Fuer Partner (alle ueber 70) bewusst ohne Fachbegriffe: keine Links,
// keine Kennungen. Die Technik sieht nur der Admin.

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
  const host = c.hostName || "Matthias Eifrig";
  const make = (medium) => buildLink(c.base, { source: c.source, medium, term: c.term });

  // 1. Direkt eintragen
  body.appendChild(bigButton("Termin im Kalender von " + host + " eintragen", () => window.open(make("crm"), "_blank", "noopener")));
  body.appendChild(el("p", "hint", "Es öffnet sich der Kalender. Dort eine freie Zeit antippen und die Angaben des Kunden eintragen."));

  // 2. Termin-Knopf fuers Handy
  const myHandy = handyLink(c.base, c.me);
  const hc = el("div", "cal-card");
  hc.appendChild(el("h3", "", "Termin-Knopf für Ihr Handy"));
  hc.appendChild(el("p", "", "Damit Sie beim Kunden vor Ort mit einem Fingertipp einen Termin eintragen können."));
  if (isPhone()) {
    hc.appendChild(bigButton("Termin-Knopf öffnen", () => (location.href = myHandy), "navy"));
    hc.appendChild(el("p", "hint", "Auf der nächsten Seite steht, wie Sie den Knopf auf Ihr Handy legen."));
  } else {
    hc.appendChild(el("p", "", "Halten Sie die Kamera Ihres Handys auf dieses Bild und tippen Sie auf den Hinweis, der erscheint. Dann öffnet sich Ihr Termin-Knopf."));
    const qb = el("div", "cal-qr");
    qb.innerHTML = qrSvg(myHandy, 5);
    hc.appendChild(qb);
    if (c.me.email) {
      hc.appendChild(
        button("Termin-Knopf an meine E-Mail schicken", "secondary", () => {
          location.href = "mailto:" + encodeURIComponent(c.me.email) + "?subject=" + encodeURIComponent("Mein Termin-Knopf") +
            "&body=" + encodeURIComponent("Auf dem Handy öffnen und antippen:\n" + myHandy);
        })
      );
    }
  }
  hc.appendChild(el("p", "hint", "Klappt es nicht? " + host + " richtet Ihnen den Knopf gern ein."));
  body.appendChild(hc);

  // 3. Kunde bucht selbst
  const kc = el("div", "cal-card");
  kc.appendChild(el("h3", "", "Kunde sucht sich selbst eine Zeit aus"));
  kc.appendChild(el("p", "", "Zeigen Sie dem Kunden diesen Code. Er hält seine Handy-Kamera darauf und bucht selbst."));
  const kq = el("div", "cal-qr hidden");
  kc.appendChild(button("Code zum Scannen zeigen", "secondary", () => {
    if (!kq.innerHTML) kq.innerHTML = qrSvg(make("qr"), 6);
    kq.classList.toggle("hidden");
  }));
  kc.appendChild(kq);
  kc.appendChild(el("p", "hint", "Für eine bestimmte Firma: auf der Seite der Firma „Termin im Kalender“ antippen. Dann können Sie den Termin auch per E-Mail, WhatsApp oder SMS schicken."));
  body.appendChild(kc);

  // Admin: Einrichtung fuer alle Personen
  if (ctx.state.role === "owner") {
    const list = (await users()).slice().sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || "", "de"));
    const card = el("div", "cal-card admin-card");
    card.appendChild(el("h3", "", "Einrichtung für die Partner (nur für dich)"));
    card.appendChild(
      el("p", "hint", "Jeder Knopf und jeder Link enthält die Kennung der Person (utm_source). In Calendly: Kalender → Filter → „Tracking IDs“. " +
        "Schick jeder Person ihren Termin-Knopf per WhatsApp oder E-Mail; sie tippt ihn an und legt ihn aufs Handy (Anleitung steht auf der Seite). " +
        "Den Signatur-Link trägst du am besten selbst in ihre Signatur ein. Kennung ändern: unter „Benutzer“.")
    );
    const tbl = el("table", "cal-table");
    tbl.innerHTML = "<thead><tr><th>Person</th><th>Kennung</th><th></th></tr></thead>";
    const tb = el("tbody");
    list.forEach((u) => {
      const tr = el("tr");
      const fn = (u.functions || [])[0] || (u.role === "owner" ? "admin" : "");
      const hl = handyLink(c.base, u);
      const first = (u.name || "").split(" ")[0];
      const msg = (first ? "Hallo " + first + ",\n\n" : "Hallo,\n\n") +
        "hier ist Ihr Termin-Knopf für das Handy:\n" + hl +
        "\n\nBitte einmal antippen. Auf der Seite steht, wie Sie den Knopf auf Ihr Handy legen. Danach genügt ein Fingertipp auf „Termin“.\n\nViele Grüße\n" + (c.me.name || "");
      tr.appendChild(el("td", "", u.name || u.email || u.uid));
      tr.appendChild(el("td", "", partnerSource(u)));
      const td = el("td", "cal-btns");
      td.appendChild(button("Knopf per WhatsApp", "secondary", () => window.open("https://wa.me/?text=" + encodeURIComponent(msg), "_blank", "noopener")));
      td.appendChild(button("Knopf per E-Mail", "secondary", () => {
        location.href = "mailto:" + encodeURIComponent(u.email || "") + "?subject=" + encodeURIComponent("Ihr Termin-Knopf fürs Handy") + "&body=" + encodeURIComponent(msg);
      }));
      td.appendChild(button("Knopf öffnen", "secondary", () => window.open(hl, "_blank", "noopener")));
      td.appendChild(button("Signatur-Link kopieren", "secondary", () => copy(buildLink(c.base, { source: partnerSource(u), medium: "signatur", term: fn }))));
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

// Kalender direkt oeffnen, mit Kunde vorausgefuellt (Telefonat, Folgetermin)
export async function openCalendlyFor(firm, contact) {
  let c;
  try {
    c = await linkContext();
  } catch (err) {
    ctx.toast("Fehler: " + err.message);
    return;
  }
  if (!c.base) {
    ctx.toast(ctx.state.role === "owner" ? "Bitte zuerst unter „Benutzer“ deinen Calendly-Link eintragen." : "Der Kalender ist noch nicht eingerichtet. Bitte bei Matthias Eifrig melden.");
    return;
  }
  const url = buildLink(c.base, {
    source: c.source, medium: "crm", content: slug(firm.unternehmen || firm.firmName) || firm.id || firm.customerId,
    term: c.term, name: contact || "", email: firm.email || "",
  });
  window.open(url, "_blank", "noopener");
}

// ---------- Dialog "Termin im Kalender" (Firmenseite, Telefonat) ----------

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
  box.appendChild(el("h3", "", "Termin im Kalender"));
  if (!c.base) {
    noLinkHint(box);
    box.appendChild(button("Schließen", "link-btn", close));
    return;
  }
  const host = c.hostName || "Matthias Eifrig";
  const person = contact || [firm.vertreter1, firm.inhaber].filter(Boolean)[0] || "";
  const myName = c.me.name || ctx.state.user.name || "";
  const link = (medium) =>
    buildLink(c.base, { source: c.source, medium, content: slug(firm.unternehmen) || firm.id, term: c.term, name: person, email: firm.email || "" });

  box.appendChild(el("p", "", "Für " + (firm.unternehmen || "diese Firma") + (person ? " (" + person + ")" : "") + "."));
  box.appendChild(bigButton("Jetzt Termin eintragen", () => window.open(link("crm"), "_blank", "noopener")));
  box.appendChild(el("p", "hint", "Der Kalender von " + host + " öffnet sich. Name und E-Mail des Kunden sind schon eingetragen."));

  box.appendChild(el("p", "call-step", "Oder: Der Kunde sucht sich selbst eine Zeit aus. Schicken per …"));
  const grid = el("div", "cal-send");
  const subject = "Terminvorschlag – G.B.V.M. GmbH";
  grid.appendChild(
    button("E-Mail", "secondary big-btn", () => {
      location.href = "mailto:" + encodeURIComponent(firm.email || "") + "?subject=" + encodeURIComponent(subject) +
        "&body=" + encodeURIComponent(mailText(host, link("email"), myName, person));
    })
  );
  grid.appendChild(
    button("WhatsApp", "secondary big-btn", () => {
      window.open("https://wa.me/?text=" + encodeURIComponent(mailText(host, link("whatsapp"), myName, person)), "_blank", "noopener");
    })
  );
  grid.appendChild(
    button("SMS", "secondary big-btn", () => {
      location.href = "sms:" + (firm.telefon || "").replace(/[^\d+]/g, "") + "?body=" + encodeURIComponent(mailText(host, link("sms"), myName, person));
    })
  );
  box.appendChild(grid);

  const qrWrap = el("details", "cal-qr-details");
  qrWrap.appendChild(el("summary", "", "Code zum Scannen zeigen (Kunde sitzt neben Ihnen)"));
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
