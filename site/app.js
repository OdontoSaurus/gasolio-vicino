"use strict";
{
  // Se qualcosa va storto lo mostro nella pagina, così il problema si vede invece di restare muto.
  const segnala = (errore) => {
    const riga = document.getElementById("stato");
    if (!riga) return;
    riga.hidden = false;
    riga.className = "errore";
    riga.textContent = "Si è verificato un errore nell'app: " + (errore && errore.message ? errore.message : errore) +
      ". Ricarica la pagina; se si ripete, mandami questa scritta.";
  };
  window.addEventListener("error", (e) => segnala(e.error || e.message));
  window.addEventListener("unhandledrejection", (e) => segnala(e.reason));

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

  // Percorsi di Google Maps: facoltativi, usati solo se su questo dispositivo è salvata una chiave personale.
  const SERVIZIO_GOOGLE = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
  const MASSIMO_GOOGLE = 25;          // distributori chiesti a Google per ogni ricerca
  const TETTO_GOOGLE_GIORNO = 500;    // uguale alla quota giornaliera impostata su Google Cloud
  const TETTO_GOOGLE_MESE = 9000;     // per dispositivo, sotto la soglia gratuita mensile di 10.000 elementi
  const CHIAVE_GOOGLE = "myfuel-chiave-google", USO_GOOGLE = "myfuel-google-uso", MEMORIA_GOOGLE = "myfuel-google-percorsi";
  const leggi = (nome, vuoto) => { try { return JSON.parse(localStorage.getItem(nome)) ?? vuoto; } catch { return vuoto; } };
  const scrivi = (nome, valore) => { try { localStorage.setItem(nome, JSON.stringify(valore)); } catch { /* senza memoria va bene lo stesso */ } };
  let chiaveGoogle = leggi(CHIAVE_GOOGLE, "");
  const meseAttuale = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}`; };
  // Google azzera la quota giornaliera a mezzanotte dell'ora del Pacifico (le 9 del mattino in Italia).
  const giornoGoogle = () => {
    try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()); }
    catch { return new Date().toDateString(); }
  };
  const usoGoogle = () => { const u = leggi(USO_GOOGLE, {}); return u.mese === meseAttuale() ? u.elementi : 0; };
  const usoGoogleOggi = () => { const u = leggi(USO_GOOGLE, {}); return u.giorno === giornoGoogle() ? (u.oggi || 0) : 0; };
  const numero = (n) => n.toLocaleString("it-IT", { useGrouping: "always" });

  function mostraConsumo() {
    const oggi = usoGoogleOggi(), mese = usoGoogle();
    const vicinoOggi = oggi >= TETTO_GOOGLE_GIORNO * 0.8, vicinoMese = mese >= TETTO_GOOGLE_MESE * 0.8;
    let avviso = "";
    if (vicinoOggi) avviso = ` Attenzione: oggi restano ${numero(Math.max(0, TETTO_GOOGLE_GIORNO - oggi))} percorsi, poi fino alle 9 di domattina uso quelli gratuiti.`;
    else if (vicinoMese) avviso = ` Attenzione: questo mese restano ${numero(Math.max(0, TETTO_GOOGLE_MESE - mese))} percorsi, poi fino al mese prossimo uso quelli gratuiti.`;
    $("consumo").hidden = !chiaveGoogle;
    $("consumo").className = "nota" + (avviso ? " vecchio" : "");
    $("consumo").textContent = `Percorsi Google su questo dispositivo: oggi ${numero(oggi)} di ${numero(TETTO_GOOGLE_GIORNO)}, ` +
      `questo mese ${numero(mese)} di ${numero(TETTO_GOOGLE_MESE)}.` + avviso;
  }

  // Le distanze di Google vengono ricordate per zona di partenza (circa 100 metri), per non richiederle ogni volta.
  const zona = () => `${posizione.lat.toFixed(3)},${posizione.lon.toFixed(3)}`;

  function avvisoGoogle(testo) {
    mostraConsumo();
    $("avviso-google").textContent = testo ||
      (chiaveGoogle ? "Chiave salvata su questo dispositivo. Il consumo di oggi e del mese è indicato in alto, sotto il numero dei distributori trovati. Il conteggio di oggi riparte alle 9 del mattino, quando Google azzera la quota giornaliera."
        : "Nessuna chiave salvata: l'app usa i percorsi gratuiti.");
  }

  async function percorsiGoogle(elenco) {
    if (usoGoogle() + elenco.length > TETTO_GOOGLE_MESE) {
      avvisoGoogle("Tetto mensile di sicurezza raggiunto su questo dispositivo: fino al mese prossimo uso i percorsi gratuiti.");
      return;
    }
    if (usoGoogleOggi() + elenco.length > TETTO_GOOGLE_GIORNO) {
      avvisoGoogle("Quota giornaliera raggiunta: fino alle 9 di domattina uso i percorsi gratuiti.");
      return;
    }
    const punto = (lat, lon) => ({ waypoint: { location: { latLng: { latitude: lat, longitude: lon } } } });
    let risposta;
    try {
      risposta = await fetch(SERVIZIO_GOOGLE, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": chiaveGoogle,
          "X-Goog-FieldMask": "originIndex,destinationIndex,distanceMeters,duration,condition",
        },
        body: JSON.stringify({
          origins: [punto(posizione.lat, posizione.lon)],
          destinations: elenco.map((v) => punto(v.r[LAT], v.r[LON])),
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_UNAWARE",
        }),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      avvisoGoogle("Google non è raggiungibile da questa pagina. Uso i percorsi gratuiti.");
      return;
    }
    const esito = await risposta.json().catch(() => null);
    if (!risposta.ok || !Array.isArray(esito)) {
      const motivo = (esito && (esito.error || (esito[0] && esito[0].error)) || {}).message || `errore ${risposta.status}`;
      avvisoGoogle(`Google ha rifiutato la richiesta: ${motivo}. Uso i percorsi gratuiti.`);
      return;
    }
    scrivi(USO_GOOGLE, { mese: meseAttuale(), elementi: usoGoogle() + elenco.length,
      giorno: giornoGoogle(), oggi: usoGoogleOggi() + elenco.length });
    const memoria = leggi(MEMORIA_GOOGLE, {});
    const diZona = memoria[zona()] || {};
    for (const voce of esito) {
      const v = elenco[voce.destinationIndex || 0];
      if (!v || voce.condition !== "ROUTE_EXISTS") continue;
      const km = (voce.distanceMeters || 0) / 1000;
      const minuti = Math.max(1, Math.round(parseFloat(voce.duration || "0") / 60));
      const chiave = `${v.r[LAT]},${v.r[LON]}`;
      strade.set(chiave, { km, minuti, google: true });
      diZona[chiave] = [Math.round(km * 100) / 100, minuti];
    }
    delete memoria[zona()];
    memoria[zona()] = diZona;                       // la zona usata per ultima va in fondo
    const zone = Object.keys(memoria);
    for (const vecchia of zone.slice(0, Math.max(0, zone.length - 15))) delete memoria[vecchia];
    scrivi(MEMORIA_GOOGLE, memoria);
    avvisoGoogle();
  }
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
        reale: !!reale, google: !!(reale && reale.google), minuti: reale ? reale.minuti : null });
    }
    // I gestori a volte comunicano un prezzo sbagliato: scarto quelli troppo lontani dal prezzo tipico della zona.
    if (trovati.length >= 4) {
      const ordinati = trovati.map((v) => v.prezzo).sort((a, b) => a - b);
      const mediana = ordinati[Math.floor(ordinati.length / 2)];
      return trovati.filter((v) => v.prezzo >= mediana * 0.8 && v.prezzo <= mediana * 1.5);
    }
    return trovati;
  }

  async function percorsiLiberi(elenco) {
    try {
      const punti = [[posizione.lon, posizione.lat], ...elenco.map((v) => [v.r[LON], v.r[LAT]])]
        .map((c) => c.join(",")).join(";");
      const risposta = await fetch(`${SERVIZIO_PERCORSI}${punti}?sources=0&annotations=distance,duration`,
        { signal: AbortSignal.timeout(15000) });
      const esito = await risposta.json();
      if (esito.code !== "Ok") return;
      elenco.forEach((v, i) => {
        const metri = esito.distances[0][i + 1], secondi = esito.durations[0][i + 1];
        const chiave = `${v.r[LAT]},${v.r[LON]}`;
        if (metri == null || strade.has(chiave)) return;   // non raggiungibile, oppure già nota
        strade.set(chiave, { km: metri / 1000, minuti: Math.max(1, Math.round(secondi / 60)) });
      });
    } catch { /* servizio non raggiungibile: restano le distanze stimate */ }
  }

  // Chiede i km reali su strada per i distributori più promettenti: prima al servizio gratuito,
  // poi, se c'è una chiave personale, a Google per i migliori.
  function chiediPercorsi(trovati) {
    clearTimeout(attesaPercorsi);
    const mioGiro = giro;
    attesaPercorsi = setTimeout(async () => {
      const perCosto = (a, b) => a.totale - b.totale;
      const liberi = trovati.filter((v) => !v.reale).sort(perCosto).slice(0, MASSIMO_PERCORSI);
      if (liberi.length) {
        await percorsiLiberi(liberi);
        if (mioGiro !== giro) return;
        mostra(false);
      }
      if (!chiaveGoogle) return;
      const migliori = calcola().sort(perCosto).slice(0, MASSIMO_GOOGLE).filter((v) => !v.google);
      if (migliori.length === 0) return;
      await percorsiGoogle(migliori);
      if (mioGiro === giro) mostra(false);
    }, 700);
  }

  function nuovaPosizione(p) {
    posizione = p;
    strade.clear();
    giro++;
    try {
      if (chiaveGoogle) {
        for (const [chiave, [km, minuti]] of Object.entries(leggi(MEMORIA_GOOGLE, {})[zona()] || {})) {
          strade.set(chiave, { km, minuti, google: true });
        }
      }
    } catch { /* un problema con le distanze ricordate non deve mai fermare la ricerca */ }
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
      voce(v.google ? "Su strada (Google)" : v.reale ? "Su strada" : "Distanza stimata", km(v.strada) + (v.minuti ? `, ${v.minuti} min` : "")),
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
  $("chiave").value = chiaveGoogle;
  avvisoGoogle();
  const cambiaChiave = (nuova) => {
    chiaveGoogle = nuova;
    $("chiave").value = nuova;
    scrivi(CHIAVE_GOOGLE, nuova);
    avvisoGoogle();
    if (posizione) nuovaPosizione(posizione);
  };
  $("salva-chiave").addEventListener("click", () => cambiaChiave($("chiave").value.trim()));
  $("togli-chiave").addEventListener("click", () => cambiaChiave(""));
  $("gps").addEventListener("click", usaGps);
  $("comune").addEventListener("change", usaComune);
  $("comune").addEventListener("keydown", (e) => { if (e.key === "Enter") usaComune(); });

  cambiaCarburante();
}
