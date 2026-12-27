# Pieno conveniente

App web che mostra il prezzo del carburante scelto nei distributori vicini e consiglia
dove fare rifornimento, contando sia il prezzo sia la strada da fare.

- `site/` è l'app (pagina statica, nessun server).
- `scripts/aggiorna_dati.py` scarica gli open data del MIMIT e prepara `site/data/`.
- `.github/workflows/pubblica.yml` aggiorna i prezzi ogni giorno e pubblica su GitHub Pages.

Dati: [open data MIMIT](https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti), licenza IODL 2.0.
