#!/bin/bash
# Installe le carnet de golf dans ton compte, sans mot de passe. Relancer met le programme à jour sans toucher aux données ni à la clé.
set -euo pipefail
SOURCE="${CARNET_SOURCE:-https://alexandrecauchy-jpg.github.io/golf/raspberry}"
PORT="${CARNET_PORT:-8096}"
D="$HOME/carnet-golf"
if [ "$(id -u)" = 0 ]; then echo "Lance ce script avec ton compte habituel, sans sudo."; exit 1; fi
mkdir -p "$D/donnees" "$HOME/.config/systemd/user"

NODE="$(command -v node || true)"
if [ -z "$NODE" ] || [ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  NODE="$D/node/bin/node"
  if [ ! -x "$NODE" ]; then
    case "$(uname -m)" in aarch64) A=arm64;; x86_64) A=x64;; *) echo "Il faut un Raspberry Pi OS 64 bits."; exit 1;; esac
    echo "Installation de Node.js dans $D..."
    U=https://nodejs.org/dist/latest-v26.x
    T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
    curl -fsSL "$U/SHASUMS256.txt" | grep "linux-$A.tar.xz\$" > "$T/somme"
    F="$(awk '{print $2}' "$T/somme")"
    curl -fsSL "$U/$F" -o "$T/$F"
    (cd "$T" && sha256sum -c --quiet somme)
    mkdir -p "$D/node"; tar -xJf "$T/$F" -C "$D/node" --strip-components=1
  fi
fi

curl -fsSL "$SOURCE/carnet.mjs" -o "$D/carnet.mjs.neuf"; mv "$D/carnet.mjs.neuf" "$D/carnet.mjs"

cat > "$HOME/.config/systemd/user/carnet-golf.service" <<UNITE
[Unit]
Description=Carnet de golf

[Service]
Environment=CARNET_PORT=$PORT
Environment="CARNET_DOSSIER=$D/donnees"
ExecStart="$NODE" "$D/carnet.mjs"
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=default.target
UNITE
systemctl --user daemon-reload
systemctl --user enable carnet-golf >/dev/null 2>&1
systemctl --user restart carnet-golf
# Sans ceci, le carnet s'arrêterait quand personne n'est connecté au Pi.
if [ "$(loginctl show-user "$(id -un)" -p Linger --value)" != yes ]; then
  loginctl enable-linger || echo "Pour qu'il reparte seul au démarrage : sudo loginctl enable-linger $(id -un)"
fi

ok() { curl -fsS "http://127.0.0.1:$PORT/" >/dev/null 2>&1; }
for _ in $(seq 1 20); do [ -f "$D/donnees/cle.txt" ] && ok && break; sleep 0.5; done
if ! ok; then echo "Le carnet n'a pas démarré. Voici pourquoi :"; systemctl --user status carnet-golf --no-pager -n 15; exit 1; fi
echo; echo "Le carnet de golf est installé."
echo "  Adresse à la maison : http://$(hostname).local:$PORT"
echo "  Clé : dans le fichier $D/donnees/cle.txt"
echo "Recopie les deux dans le jeu, sous « Ma sauvegarde »."
