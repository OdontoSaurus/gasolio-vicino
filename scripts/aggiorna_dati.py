#!/usr/bin/env python3
"""Scarica gli open data MIMIT sui prezzi dei carburanti e prepara i file per l'app.

Fonte (licenza IODL 2.0):
  https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti

Uso:
  python3 scripts/aggiorna_dati.py CARTELLA_USCITA [prezzi.csv anagrafica.csv]

Senza i due file locali, li scarica dal sito del Ministero.
Per ogni carburante scrive CARTELLA_USCITA/<carburante>.json con questa forma:
  {"estrazione": "AAAA-MM-GG", "righe": [[lat, lon, nome, bandiera, indirizzo,
    comune, provincia, prezzo_self, data_self, prezzo_servito, data_servito], ...]}
"""
import csv
import io
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

BASE = "https://www.mimit.gov.it/images/exportCSV/"
URL_PREZZI = BASE + "prezzo_alle_8.csv"
URL_ANAGRAFICA = BASE + "anagrafica_impianti_attivi.csv"

# Solo i carburanti standard: quelli "speciali" hanno nomi diversi per ogni marchio.
CARBURANTI = {"gasolio": "gasolio", "benzina": "benzina", "gpl": "gpl", "metano": "metano"}

# Limiti geografici dell'Italia, per scartare coordinate chiaramente sbagliate.
LAT_MIN, LAT_MAX, LON_MIN, LON_MAX = 35.0, 47.5, 6.0, 19.0
MINIMO_IMPIANTI = 1000  # sotto questa soglia il file è considerato incompleto


def scarica(url, tentativi=4):
    """Scarica un file, riprovando se il sito del Ministero non risponde."""
    richiesta = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (aggiornamento-prezzi)"})
    for tentativo in range(1, tentativi + 1):
        try:
            with urllib.request.urlopen(richiesta, timeout=60) as risposta:
                return risposta.read()
        except OSError as errore:
            print(f"Tentativo {tentativo} di {tentativi} fallito per {url}: {errore}", file=sys.stderr)
            if tentativo == tentativi:
                raise
            time.sleep(20 * tentativo)


def decodifica(dati):
    for codifica in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return dati.decode(codifica)
        except UnicodeDecodeError:
            continue
    raise ValueError("codifica del file non riconosciuta")


def leggi_tabella(testo):
    """Restituisce (data di estrazione, righe). Salta le righe prima dell'intestazione."""
    linee = testo.splitlines()
    estrazione = None
    inizio = None
    for i, linea in enumerate(linee[:10]):
        trovata = re.search(r"(\d{4}-\d{2}-\d{2})", linea)
        if trovata and estrazione is None and not linea.lower().startswith("idimpianto"):
            estrazione = trovata.group(1)
        if linea.lower().lstrip("\ufeff").startswith("idimpianto"):
            inizio = i
            break
    if inizio is None:
        raise ValueError("intestazione 'idImpianto' non trovata")
    intestazione = linee[inizio]
    separatore = "|" if "|" in intestazione else ";"
    lettore = csv.reader(io.StringIO("\n".join(linee[inizio + 1:])), delimiter=separatore, quoting=csv.QUOTE_NONE)
    return estrazione, [riga for riga in lettore if riga]


def numero(testo):
    try:
        return float(testo.strip().replace(",", "."))
    except (ValueError, AttributeError):
        return None


def data_iso(testo):
    """Da 'GG/MM/AAAA hh:mm:ss' a 'AAAA-MM-GG hh:mm:ss' (ordinabile come testo)."""
    trovata = re.match(r"(\d{2})/(\d{2})/(\d{4})(?:\s+(\d{2}:\d{2}:\d{2}))?", testo.strip())
    if not trovata:
        return ""
    g, m, a, ora = trovata.groups()
    return f"{a}-{m}-{g} {ora or '00:00:00'}"


def leggi_anagrafica(testo):
    _, righe = leggi_tabella(testo)
    impianti = {}
    for riga in righe:
        if len(riga) < 10:
            continue
        # L'indirizzo può contenere il separatore: le coordinate sono sempre le ultime due colonne.
        lat, lon = numero(riga[-2]), numero(riga[-1])
        if lat is None or lon is None:
            continue
        if not (LAT_MIN <= lat <= LAT_MAX and LON_MIN <= lon <= LON_MAX):
            continue
        provincia, comune = riga[-3].strip(), riga[-4].strip()
        indirizzo = " ".join(parte.strip() for parte in riga[5:-4]).strip()
        impianti[riga[0].strip()] = [
            round(lat, 5), round(lon, 5), riga[4].strip(), riga[2].strip(),
            indirizzo, comune, provincia,
        ]
    return impianti


def leggi_prezzi(testo):
    estrazione, righe = leggi_tabella(testo)
    prezzi = {}  # (carburante, idimpianto) -> {0/1: (prezzo, data)}
    for riga in righe:
        if len(riga) < 5:
            continue
        carburante = CARBURANTI.get(riga[1].strip().lower())
        prezzo = numero(riga[2])
        if carburante is None or prezzo is None or not (0.3 < prezzo < 5):
            continue
        self_service = 1 if riga[3].strip() == "1" else 0
        quando = data_iso(riga[4])
        voce = prezzi.setdefault((carburante, riga[0].strip()), {})
        if self_service not in voce or quando > voce[self_service][1]:
            voce[self_service] = (round(prezzo, 3), quando)
    return estrazione, prezzi


def costruisci(testo_prezzi, testo_anagrafica):
    impianti = leggi_anagrafica(testo_anagrafica)
    estrazione, prezzi = leggi_prezzi(testo_prezzi)
    uscita = {nome: [] for nome in set(CARBURANTI.values())}
    for (carburante, idimpianto), voce in prezzi.items():
        impianto = impianti.get(idimpianto)
        if impianto is None:
            continue
        self_p, self_d = voce.get(1, (None, ""))
        serv_p, serv_d = voce.get(0, (None, ""))
        uscita[carburante].append(impianto + [self_p, self_d[:10], serv_p, serv_d[:10]])
    return estrazione, uscita


def main():
    if len(sys.argv) not in (2, 4):
        sys.exit(__doc__)
    cartella = Path(sys.argv[1])
    if len(sys.argv) == 4:
        dati_prezzi, dati_anagrafica = Path(sys.argv[2]).read_bytes(), Path(sys.argv[3]).read_bytes()
    else:
        dati_prezzi, dati_anagrafica = scarica(URL_PREZZI), scarica(URL_ANAGRAFICA)
    estrazione, uscita = costruisci(decodifica(dati_prezzi), decodifica(dati_anagrafica))
    if len(sys.argv) == 2 and len(uscita["gasolio"]) < MINIMO_IMPIANTI:
        sys.exit(f"Dati incompleti: solo {len(uscita['gasolio'])} impianti con gasolio. Non aggiorno.")
    cartella.mkdir(parents=True, exist_ok=True)
    for carburante, righe in uscita.items():
        righe.sort(key=lambda r: (r[0], r[1]))
        contenuto = {"estrazione": estrazione, "righe": righe}
        (cartella / f"{carburante}.json").write_text(
            json.dumps(contenuto, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"{carburante}: {len(righe)} impianti")
    print(f"Estrazione del {estrazione}")


if __name__ == "__main__":
    main()
