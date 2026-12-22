#!/bin/sh
# Da eseguire prima di ogni pubblicazione: cambia il numero di versione
# così browser e app nella Home scaricano subito i file nuovi.
set -e
cd "$(dirname "$0")"
V=$(date +%Y%m%d%H%M)
sed -i.bak -E "s/(style\.css|app\.js)\?v=[0-9]+/\1?v=$V/g" index.html
sed -i.bak -E "s/const APP_VERSION = '[0-9]+'/const APP_VERSION = '$V'/" app.js
printf '{"v":"%s"}\n' "$V" > version.json
rm -f index.html.bak app.js.bak
echo "Versione $V"
