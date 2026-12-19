#!/bin/bash
# setup-gifs.sh
# 1.10.0 — Scarica in locale la libreria delle GIF della chat e delle reazioni:
#   • Noto Animated Emoji di Google (circa 900 emoji animate, licenza CC BY 4.0):
#     l'elenco (api.json, con categorie e parole chiave), l'animazione di ognuna
#     (<codice>.json, formato Lottie, leggero e nitido a ogni dimensione) e la
#     sua immagine ferma (<codice>.svg) per l'anteprima nel selettore;
#   • lottie-web (licenza MIT), il riproduttore delle animazioni, in versione «light».
# Tutto finisce in public/assets/vendor/gifs: niente servizi esterni durante le
# riunioni. L'aggiornamento notturno (aggiorna-tutto.sh) chiede ogni notte le ultime
# versioni con --versioni e rilancia lo script quando Google pubblica animazioni nuove
# o esce un lottie-web nuovo.
# Le GIF «vere» (meme) richiederebbero un servizio esterno (Giphy, Tenor, KLIPY…):
# qui di proposito non ci sono.
#
# Uso:
#   bash setup-gifs.sh              # scarica tutto (≈60 MB, qualche minuto)
#   bash setup-gifs.sh --versioni   # dice solo le ultime versioni, non scarica niente
# Ogni versione esce in una riga «VERSIONE <nome> <versione>».

set -e

DEST="public/assets/vendor/gifs"
API="https://googlefonts.github.io/noto-emoji-animation/data/api.json"
ASSET="https://fonts.gstatic.com/s/e/notoemoji/latest"
CURL=(curl -fsSL --retry 3 --retry-delay 2)
PARALLELO="${GIF_PARALLELO:-8}"

npm_ultima() {   # $1 pacchetto npm → ultima versione pubblicata
  "${CURL[@]}" -m 20 "https://registry.npmjs.org/$1/latest" 2>/dev/null \
    | grep -o '"version":[[:space:]]*"[^"]*"' | head -1 | sed -E 's/.*"([^"]*)"$/\1/'
}

LOTTIE_VER="${LOTTIE_VER:-$(npm_ultima lottie-web)}"
if [[ ! "$LOTTIE_VER" =~ ^[0-9A-Za-z._+-]+$ ]]; then
  echo "FALLITO: non riesco a sapere l'ultima versione di lottie-web (registro npm non raggiungibile?)"; exit 1
fi
TMP_API=$(mktemp)
trap 'rm -f "$TMP_API"' EXIT
"${CURL[@]}" -m 60 -o "$TMP_API" "$API" || { echo "FALLITO: elenco delle emoji animate ($API)"; exit 1; }
CODICI=$(grep -oE '"codepoint":[[:space:]]*"[0-9a-f_]+"' "$TMP_API" | sed -E 's/.*"([0-9a-f_]+)"$/\1/' | sort -u)
N=$(printf '%s\n' "$CODICI" | grep -c . || true)
(( N >= 100 )) || { echo "VUOTO: l'elenco delle emoji animate ha solo $N voci"; exit 1; }
# la «versione» della libreria è l'impronta dell'elenco: cambia quando Google aggiunge o rifà animazioni
IMPRONTA=$(sha256sum "$TMP_API" | cut -c1-12)
echo "VERSIONE lottie-web $LOTTIE_VER"
echo "VERSIONE noto-animated-emoji $IMPRONTA"
[ "${1:-}" = "--versioni" ] && exit 0

echo "→ lottie-web ${LOTTIE_VER} e ${N} emoji animate in $DEST"
mkdir -p "$DEST"
cp "$TMP_API" "$DEST/api.json"
"${CURL[@]}" -m 60 -o "$DEST/lottie_light.min.js" "https://cdn.jsdelivr.net/npm/lottie-web@${LOTTIE_VER}/build/player/lottie_light.min.js" \
  || { echo "FALLITO: lottie-web ${LOTTIE_VER}"; exit 1; }
"${CURL[@]}" -m 60 -o "$DEST/LICENSE-lottie-web.txt" "https://cdn.jsdelivr.net/npm/lottie-web@${LOTTIE_VER}/LICENSE.md" || true
printf '%s\n' "Noto Animated Emoji — Google LLC — Creative Commons Attribution 4.0 International (CC BY 4.0)" \
  "https://googlefonts.github.io/noto-emoji-animation/" "https://creativecommons.org/licenses/by/4.0/" > "$DEST/LICENSE-noto-animated-emoji.txt"

scarica() {   # $1 codice → $DEST/<codice>.json e .svg (riprova da solo; se non va lo scrive)
  local c="$1" ok=1
  curl -fsSL --retry 3 --retry-delay 2 -m 60 -o "$DEST/$c.json" "$ASSET/$c/lottie.json" 2>/dev/null || ok=0
  curl -fsSL --retry 3 --retry-delay 2 -m 60 -o "$DEST/$c.svg" "$ASSET/$c/emoji.svg" 2>/dev/null || ok=0
  if [[ $ok == 0 || ! -s "$DEST/$c.json" ]]; then rm -f "$DEST/$c.json" "$DEST/$c.svg"; echo "MANCA $c"; fi
}
export -f scarica; export DEST ASSET
MANCANTI=$(printf '%s\n' "$CODICI" | xargs -P "$PARALLELO" -I{} bash -c 'scarica "$@"' _ {} | grep -c '^MANCA' || true)
# qualche animazione può mancare dalla CDN: il selettore la salta. Se mancano in tante, qualcosa non va.
if (( MANCANTI * 50 > N )); then echo "FALLITO: $MANCANTI animazioni su $N non scaricate"; exit 1; fi
(( MANCANTI )) && echo "  ⚠ $MANCANTI animazioni non disponibili (saltate)"
echo "  ✓ $(( N - MANCANTI )) animazioni, $(du -sh "$DEST" | cut -f1)"
echo "✓ GIF pronte (la cartella è montata nel container: basta ricaricare la pagina)"
