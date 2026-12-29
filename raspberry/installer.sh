#!/bin/bash
# Installe le carnet de golf sur un Raspberry Pi. Relancer ce script met à jour le programme sans toucher aux données ni à la clé.
set -euo pipefail
SOURCE="${CARNET_SOURCE:-https://alexandrecauchy-jpg.github.io/golf/raspberry}"
PORT="${CARNET_PORT:-8096}"
DOSSIER="$HOME/carnet-golf"

if [ "$(id -u)" = 0 ]; then echo "Lance ce script avec ton compte habituel, sans sudo."; exit 1; fi
if ! command -v systemctl >/dev/null; then echo "Ce système n'a pas systemd : l'installation automatique ne va pas ici."; exit 1; fi

if ! command -v node >/dev/null; then echo "Installation de Node.js…"; sudo apt-get update -qq; sudo apt-get install -y -qq nodejs; fi
VERSION="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$VERSION" -lt 18 ]; then echo "Node.js $VERSION est trop vieux : il faut la version 18 ou plus. Mets Raspberry Pi OS à jour, puis relance."; exit 1; fi

mkdir -p "$DOSSIER"
ICI="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
if [ -n "$ICI" ] && [ -f "$ICI/carnet.mjs" ]; then
  [ "$ICI" = "$DOSSIER" ] || cp "$ICI/carnet.mjs" "$DOSSIER/carnet.mjs"
else
  curl -fsSL "$SOURCE/carnet.mjs" -o "$DOSSIER/carnet.mjs.neuf"; mv "$DOSSIER/carnet.mjs.neuf" "$DOSSIER/carnet.mjs"
fi
mkdir -p "$DOSSIER/donnees"

sudo tee /etc/systemd/system/carnet-golf.service >/dev/null <<UNITE
[Unit]
Description=Carnet de golf
After=network.target

[Service]
User=$(id -un)
Environment=CARNET_PORT=$PORT
Environment="CARNET_DOSSIER=$DOSSIER/donnees"
ExecStart=$(command -v node) "$DOSSIER/carnet.mjs"
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths="$DOSSIER/donnees"
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNITE
sudo systemctl daemon-reload
sudo systemctl enable carnet-golf >/dev/null 2>&1
sudo systemctl restart carnet-golf

for _ in $(seq 1 20); do [ -f "$DOSSIER/donnees/cle.txt" ] && curl -fsS "http://127.0.0.1:$PORT/" >/dev/null 2>&1 && break; sleep 0.5; done
if ! curl -fsS "http://127.0.0.1:$PORT/" >/dev/null 2>&1; then echo "Le carnet n'a pas démarré. Voici pourquoi :"; sudo journalctl -u carnet-golf -n 15 --no-pager; exit 1; fi
echo
echo "Le carnet de golf est installé."
echo "  Adresse à la maison : http://$(hostname).local:$PORT"
echo "  Clé                 : $(cat "$DOSSIER/donnees/cle.txt")"
echo "Recopie les deux dans le jeu, sous « Ma sauvegarde »."
