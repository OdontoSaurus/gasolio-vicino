"use strict";
{
  // Posizione delle colonne in ogni riga dei file data/<carburante>.json
  const LAT = 0, LON = 1, NOME = 2, BANDIERA = 3, INDIRIZZO = 4, COMUNE = 5, PROVINCIA = 6,
    P_SELF = 7, D_SELF = 8, P_SERVITO = 9, D_SERVITO = 10;

  const FATTORE_STRADA = 1.3;   // da linea d'aria a strada reale (stima)
  const GIORNI_VECCHIO = 7;     // oltre questi giorni il prezzo è segnalato
  const GIORNI_SCARTATO = 30;   // oltre questi giorni il prezzo non è considerato
  const PREDEFINITI = { carburante: "gasolio", modo: "self", ordine: "totale", kml: 15, litri: 40, raggio: 10 };
  const CHIAVE = "pieno-conveniente";

  const $ = (id) => document.getElementById(id);
  const euro = (n, cifre = 2) => n.toLocaleString("it-IT", { minimumFractionDigits: cifre, maximumFractionDigits: cifre }) + " €";
  const km = (n) => n.toLocaleString("it-IT", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " km";

  let impostazioni = { ...PREDEFINITI };
  try { impostazioni = { ...PREDEFINITI, ...JSON.parse(localStorage.getItem(CHIAVE) || "{}") }; } catch { /* senza memoria va bene lo stesso */ }
  const salva = () => { try { localStorage.setItem(CHIAVE, JSON.stringify(impostazioni)); } catch { /* idem */ } };

  let dati = null;        // { estrazione, righe }
  let posizione = null;   // { lat, lon, nome }
  let comuni = new Map(); // "comune (pr)" -> { lat, lon, nome }
  const archivio = {};    // carburante -> dati già scaricati
  const strade = new Map(); // "lat,lon" del distributore -> { km, minuti } su strada, per la posizione attuale
  const SERVIZIO_PERCORSI = "https://router.project-osrm.org/table/v1/driving/";
  const MASSIMO_PERCORSI = 80;  // distributori per cui chiedo la strada reale a ogni ricerca
  let attesaPercorsi = null;
  let giro = 0;                 // cambia a ogni nuova posizione, per ignorare risposte arrivate tardi

  function stato(testo, errore = false) {
    $("stato").textContent = testo;
    $("stato").className = errore ? "errore" : "";
    $("stato").hidden = !testo;
  }

  function distanzaKm(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
      Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(a));
  }

  function giorniDa(dataIso) {
    if (!dataIso) return Infinity;
    const [a, m, g] = dataIso.split("-").map(Number);
    return Math.floor((Date.now() - new Date(a, m - 1, g).getTime()) / 86400000);
  }

  function dataItaliana(dataIso) {
    if (!dataIso) return "";
    const [a, m, g] = dataIso.split("-");
    return `${g}/${m}/${a}`;
  }

  async function carica(carburante) {
    if (!archivio[carburante]) {
      const risposta = await fetch(`data/${carburante}.json`, { cache: "no-cache" });
      if (!risposta.ok) throw new Error("prezzi non disponibili");
      archivio[carburante] = await risposta.json();
    }
    dati = archivio[carburante];
    // Elenco dei comuni, ricavato dai distributori: il centro è la media delle loro coordinate.
    const somme = new Map();
    for (const r of dati.righe) {
      const chiave = `${r[COMUNE]} (${r[PROVINCIA]})`.toLowerCase();
      const s = somme.get(chiave) || { lat: 0, lon: 0, n: 0, nome: `${r[COMUNE]} (${r[PROVINCIA]})` };
      s.lat += r[LAT]; s.lon += r[LON]; s.n++;
      somme.set(chiave, s);
    }
    comuni = new Map([...somme].map(([k, s]) => [k, { lat: s.lat / s.n, lon: s.lon / s.n, nome: s.nome }]));
    const elenco = $("comuni");
    elenco.textContent = "";
    for (const nome of [...comuni.values()].map((c) => c.nome).sort((a, b) => a.localeCompare(b, "it"))) {
      const opzione = document.createElement("option");
      opzione.value = nome;
      elenco.append(opzione);
    }
    $("aggiornamento").textContent = dati.estrazione
      ? `Prezzi in vigore alle 8 del ${dataItaliana(dati.estrazione)}.` : "";
  }

  function calcola() {
    const { modo, kml, litri, raggio } = impostazioni;
    const iPrezzo = modo === "self" ? P_SELF : P_SERVITO;
    const iData = modo === "self" ? D_SELF : D_SERVITO;
    // Scarto veloce: un grado di latitudine vale circa 111 km.
    const margine = raggio / 111;
    const trovati = [];
    for (const r of dati.righe) {
      if (Math.abs(r[LAT] - posizione.lat) > margine) continue;
      const prezzo = r[iPrezzo];
      if (prezzo == null) continue;
      const giorni = giorniDa(r[iData]);
      if (giorni > GIORNI_SCARTATO) continue;
      const aria = distanzaKm(posizione.lat, posizione.lon, r[LAT], r[LON]);
      if (aria > raggio) continue;   // la strada non è mai più corta della linea d'aria
      const reale = strade.get(`${r[LAT]},${r[LON]}`);
      const strada = reale ? reale.km : aria * FATTORE_STRADA;
      if (strada > raggio) continue;
      const viaggio = (strada * 2 / kml) * prezzo;   // andata e ritorno
      trovati.push({ r, prezzo, giorni, data: r[iData], strada, viaggio, totale: prezzo * litri + viaggio,
        reale: !!reale, minuti: reale ? reale.minuti : null });
    }
    // I gestori a volte comunicano un prezzo sbagliato: scarto quelli troppo lontani dal prezzo tipico della zona.
    if (trovati.length >= 4) {
      const ordinati = trovati.map((v) => v.prezzo).sort((a, b) => a - b);
      const mediana = ordinati[Math.floor(ordinati.length / 2)];
      return trovati.filter((v) => v.prezzo >= mediana * 0.8 && v.prezzo <= mediana * 1.5);
    }
    return trovati;
  }

  // Chiede al servizio di percorsi i km reali su strada per i distributori più promettenti.
  function chiediPercorsi(trovati) {
    clearTimeout(attesaPercorsi);
    const mancanti = trovati.filter((v) => !v.reale).sort((a, b) => a.totale - b.totale).slice(0, MASSIMO_PERCORSI);
    if (mancanti.length === 0) return;
    const mioGiro = giro;
    attesaPercorsi = setTimeout(async () => {
      try {
        const punti = [[posizione.lon, posizione.lat], ...mancanti.map((v) => [v.r[LON], v.r[LAT]])]
          .map((c) => c.join(",")).join(";");
        const risposta = await fetch(`${SERVIZIO_PERCORSI}${punti}?sources=0&annotations=distance,duration`,
          { signal: AbortSignal.timeout(15000) });
        const esito = await risposta.json();
        if (mioGiro !== giro || esito.code !== "Ok") return;
        mancanti.forEach((v, i) => {
          const metri = esito.distances[0][i + 1], secondi = esito.durations[0][i + 1];
          if (metri == null) return;   // punto non raggiungibile: resta la stima
          strade.set(`${v.r[LAT]},${v.r[LON]}`, { km: metri / 1000, minuti: Math.max(1, Math.round(secondi / 60)) });
        });
        mostra(false);
      } catch { /* servizio non raggiungibile: restano le distanze stimate */ }
    }, 700);
  }

  function nuovaPosizione(p) {
    posizione = p;
    strade.clear();
    giro++;
    mostra();
  }

  function scheda(v, perche) {
    const el = document.createElement("div");
    el.className = "scheda";
    const r = v.r;
    const nome = r[BANDIERA] && !r[NOME].toLowerCase().includes(r[BANDIERA].toLowerCase())
      ? `${r[BANDIERA]} · ${r[NOME]}` : (r[NOME] || r[BANDIERA] || "Distributore");

    const testa = document.createElement("div");
    testa.className = "testa";
    const n = document.createElement("span"); n.className = "nome"; n.textContent = nome;
    const p = document.createElement("span"); p.className = "prezzo"; p.textContent = euro(v.prezzo, 3);
    testa.append(n, p);

    const dove = document.createElement("div");
    dove.className = "dove";
    dove.textContent = [r[INDIRIZZO].replace(/\bnull\b/gi, "").trim(), `${r[COMUNE]} (${r[PROVINCIA]})`].filter(Boolean).join(", ");

    const numeri = document.createElement("div");
    numeri.className = "numeri";
    const voce = (etichetta, valore) => {
      const s = document.createElement("span");
      const b = document.createElement("b"); b.textContent = valore;
      s.append(etichetta + " ", b);
      return s;
    };
    numeri.append(
      voce(v.reale ? "Su strada" : "Distanza stimata", km(v.strada) + (v.minuti ? `, ${v.minuti} min` : "")),
      voce("Costo reale", euro(v.totale)),
      voce("di cui viaggio", euro(v.viaggio)),
    );

    const quando = document.createElement("div");
    quando.className = "dove" + (v.giorni > GIORNI_VECCHIO ? " vecchio" : "");
    quando.textContent = v.giorni > GIORNI_VECCHIO
      ? `Prezzo comunicato il ${dataItaliana(v.data)}: potrebbe non essere più valido.`
      : `Prezzo comunicato il ${dataItaliana(v.data)}.`;

    el.append(testa, dove, numeri, quando);

    if (perche) {
      const t = document.createElement("p");
      t.className = "perche";
      t.textContent = perche;
      el.append(t);
    }
    const azioni = document.createElement("div");
    azioni.className = "azioni";
    const link = document.createElement("a");
    link.href = `https://www.google.com/maps/dir/?api=1&destination=${r[LAT]},${r[LON]}`;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Portami lì";
    azioni.append(link);
    el.append(azioni);
    return el;
  }

  function mostra(aggiornaPercorsi = true) {
    if (!dati || !posizione) return;
    const trovati = calcola();
    if (aggiornaPercorsi) chiediPercorsi(trovati);
    const { litri, raggio, ordine } = impostazioni;
    $("consiglio").hidden = $("elenco").hidden = trovati.length === 0;
    if (trovati.length === 0) {
      stato(`Nessun distributore con questo carburante entro ${raggio} km da ${posizione.nome}. Prova ad aumentare il raggio qui sopra.`, true);
      return;
    }
    stato(`${trovati.length} distributori entro ${raggio} km da ${posizione.nome}.`);

    const migliore = trovati.reduce((a, b) => (b.totale < a.totale ? b : a));
    const vicino = trovati.reduce((a, b) => (b.strada < a.strada ? b : a));
    const economico = trovati.reduce((a, b) => (b.prezzo < a.prezzo ? b : a));
    const frasi = [];
    if (migliore !== vicino) {
      frasi.push(`Rispetto al più vicino (${km(vicino.strada)}, ${euro(vicino.prezzo, 3)} al litro) risparmi ${euro(vicino.totale - migliore.totale)} su ${litri} litri, strada compresa.`);
    } else if (trovati.length > 1) {
      frasi.push("È anche il più vicino a te.");
    }
    if (migliore !== economico) {
      frasi.push(`Ce n'è uno con il prezzo più basso (${euro(economico.prezzo, 3)} a ${km(economico.strada)}), ma la strada in più ti costerebbe ${euro(economico.totale - migliore.totale)} in più.`);
    } else if (trovati.length > 1) {
      frasi.push("Ha anche il prezzo al litro più basso della zona.");
    }
    $("migliore").replaceChildren(scheda(migliore, frasi.join(" ")));

    const chiave = { totale: "totale", prezzo: "prezzo", distanza: "strada" }[ordine] || "totale";
    trovati.sort((a, b) => a[chiave] - b[chiave]);
    const lista = $("lista");
    lista.textContent = "";
    for (const v of trovati.slice(0, 50)) {
      const li = document.createElement("li");
      li.append(scheda(v));
      lista.append(li);
    }
    $("titolo-elenco").textContent = trovati.length > 50
      ? "I primi 50 distributori nel raggio" : "Tutti i distributori nel raggio";
  }

  async function cambiaCarburante() {
    stato("Carico i prezzi…");
    try {
      await carica(impostazioni.carburante);
      stato(posizione ? "" : "Tocca «Usa la mia posizione» oppure scrivi un comune.");
      mostra();
    } catch {
      $("consiglio").hidden = $("elenco").hidden = true;
      stato("Non riesco a caricare i prezzi. Controlla la connessione e riprova.", true);
    }
  }

  function usaGps() {
    if (!navigator.geolocation) {
      stato("Questo dispositivo non fornisce la posizione. Scrivi un comune.", true);
      return;
    }
    const bottone = $("gps");
    bottone.disabled = true;
    bottone.textContent = "Cerco la tua posizione…";
    const fine = () => { bottone.disabled = false; bottone.textContent = "Usa la mia posizione"; };
    navigator.geolocation.getCurrentPosition((p) => {
      fine();
      $("comune").value = "";
      nuovaPosizione({ lat: p.coords.latitude, lon: p.coords.longitude, nome: "te" });
    }, (e) => {
      fine();
      stato(e.code === 1
        ? "Non ho il permesso di leggere la posizione. Consentilo nelle impostazioni del browser oppure scrivi un comune."
        : "Non riesco a trovare la tua posizione. Riprova all'aperto oppure scrivi un comune.", true);
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }

  function usaComune() {
    const testo = $("comune").value.trim().toLowerCase();
    if (!testo) return;
    let trovato = comuni.get(testo);
    if (!trovato) {
      const chiave = [...comuni.keys()].find((k) => k.startsWith(testo + " (")) ||
        [...comuni.keys()].find((k) => k.startsWith(testo));
      trovato = chiave && comuni.get(chiave);
    }
    if (!trovato) {
      stato("Non trovo questo comune tra quelli con distributori. Controlla come è scritto.", true);
      return;
    }
    nuovaPosizione(trovato);
  }

  // Collega i controlli alle impostazioni
  for (const id of ["carburante", "modo", "ordine"]) {
    $(id).value = impostazioni[id];
    $(id).addEventListener("change", () => {
      impostazioni[id] = $(id).value;
      salva();
      if (id === "carburante") cambiaCarburante(); else mostra();
    });
  }
  for (const id of ["kml", "litri", "raggio"]) {
    $(id).value = impostazioni[id];
    $(id).addEventListener("input", () => {
      const n = parseFloat($(id).value.replace(",", "."));
      if (!(n > 0)) return;
      impostazioni[id] = n;
      salva();
      mostra();
    });
  }
  $("gps").addEventListener("click", usaGps);
  $("comune").addEventListener("change", usaComune);
  $("comune").addEventListener("keydown", (e) => { if (e.key === "Enter") usaComune(); });

  cambiaCarburante();
}
