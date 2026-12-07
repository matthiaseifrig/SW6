// Termingelder (nur Uebersicht, keine Abrechnung): Wer einen Termin
// vereinbart, bekommt ihn gutgeschrieben, sobald der Termin als
// "durchgefuehrt" eingetragen ist. Vor Ort vereinbart = 100 EUR,
// am Telefon vereinbart = 50 EUR. Die Art fragt das Terminformular ab
// (Feld "channel" am Termin).
export const TERMINGELD = { vorort: 100, telefon: 50 };
export const CHANNEL_LABELS = { telefon: "Am Telefon", vorort: "Vor Ort" };
export const CHANNEL_TEXT = { telefon: "am Telefon", vorort: "vor Ort" };

// Alte Termine ohne Angabe: von Pre-Sales vereinbart = Telefon, sonst vor Ort.
export function apptChannel(a) {
  if (a.channel === "telefon" || a.channel === "vorort") return a.channel;
  return a.setByFunction === "presales" ? "telefon" : "vorort";
}

export function termingeld(a) {
  return a.status === "durchgefuehrt" ? TERMINGELD[apptChannel(a)] || 0 : 0;
}

// Summe + Anzahl je Art fuer eine Liste von Terminen
export function sumTermingeld(list) {
  const done = list.filter((a) => a.status === "durchgefuehrt");
  const vorort = done.filter((a) => apptChannel(a) === "vorort").length;
  const telefon = done.length - vorort;
  return { sum: vorort * TERMINGELD.vorort + telefon * TERMINGELD.telefon, vorort, telefon };
}

export const TERMINGELD_HINT = "je durchgeführtem Termin: " + TERMINGELD.vorort + " € vor Ort, " + TERMINGELD.telefon + " € am Telefon vereinbart";

// Zwei grosse Knoepfe "Am Telefon" / "Vor Ort"; onPick(key)
export function channelButtons(container, onPick) {
  const row = document.createElement("div");
  row.className = "choice-row channel-row";
  Object.entries(CHANNEL_LABELS).forEach(([key, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "choice-btn";
    b.dataset.channel = key;
    b.textContent = label + " (" + TERMINGELD[key] + " €)";
    b.addEventListener("click", () => {
      row.querySelectorAll(".choice-btn").forEach((x) => x.classList.toggle("active", x === b));
      onPick(key);
    });
    row.appendChild(b);
  });
  container.appendChild(row);
  return row;
}
