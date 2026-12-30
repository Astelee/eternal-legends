#!/usr/bin/env bash
# Eternal Legends (Wartune Ultra) — entrypoint do container.
# Replica o start-server.sh (Linux), adaptado para container:
#   1. coordenador inter-reino (porta 8900)
#   2. reino RageZone  (porta 8899, admin 8080, banco game.sqlite)
#   3. reino RageZone1 (porta 8901, admin 8081, banco main1.sqlite)
# Diferenças para o start-server.sh local:
#   - escuta em 0.0.0.0 (não 127.0.0.1) para aceitar conexões externas;
#   - logs vão para stdout/stderr (docker logs), não para arquivos;
#   - supervisiona os processos: se um cair, o container para (o
#     orquestrador reinicia — restart: unless-stopped no compose, ou a
#     política de restart do Railway).
# Não modifica o código do servidor.
#
# Modos de execução (variável ETERNAL_MODE):
#   - "full" (padrão quando não há PORT): coordenador + 2 reinos.
#     Uso de RAM medido: ~1 GB (coordenador ~100 MB + cada reino ~450 MB).
#     É o modo do docker-compose e do deploy local.
#   - "single" (padrão quando a variável PORT existe, ou seja, no Railway):
#     só o reino RageZone, sem coordenador e sem RageZone1.
#     Uso de RAM medido: ~460 MB — cabe no limite de 0,5 GB do Railway Free.
#     O reino roda em modo single (WARTUNE_REALM_MODE != 'multi'), então os
#     recursos inter-reino (ex.: batalha de guilda entre reinos) ficam
#     desligados; o jogo em si (login, missões, batalhas, campanhas, etc.)
#     funciona normalmente no RageZone. Nenhum conteúdo é removido.
#     Para forçar o modo full no Railway (precisa de >1 GB de RAM, ou seja,
#     plano pago), defina ETERNAL_MODE=full nas variáveis do serviço.
#
# Porta do jogo (variável PORT, definida pelo Railway):
#   - Se PORT existir, o RageZone escuta nela (é a porta que o proxy do
#     Railway encaminha para a URL pública). Se não existir, usa 8899.
#   - Coordenador (8900), RageZone1 (8901) e admins (8080, 8081) ficam
#     internos (localhost) e não são expostos no Railway (só 1 porta
#     pública por serviço). No docker-compose, as 5 portas são publicadas.
set -u

# Limite do heap do Node (Railway, 512 MB): o rebuild frio do bundle do
# cliente (11 MB, ~20 patches) alocava ~1,1 GB de pico e o OOM-killer do
# container matava o processo, que entrava em crash-loop (dez/2026). Com o
# limite, o V8 coleta durante o rebuild em vez de crescer sem parar.
# 384 MB: o servidor precisa de ~263 MB só para subir, e o rebuild com a
# cadeia de patches em um único binding cabe no limite (testado
# localmente). Sem limite, o processo cresce até o OOM do container; com
# 256 MB, nem sobe (é o crash de dez/2026 do entrypoint com o cap de 256).
export NODE_OPTIONS="--max-old-space-size=384"

APP_DIR="/app"
SERVER_DIR="$APP_DIR/server"
DATA_DIR="$SERVER_DIR/data"
SEED_DIR="$SERVER_DIR/data-seed"
LOG_DIR="$APP_DIR/logs"
REALM_CONFIG="$SERVER_DIR/realms.local.json"
NODE_BIN="$(command -v node)"

mkdir -p "$LOG_DIR" "$DATA_DIR"

gen_token() { head -c 32 /dev/urandom | base64 | tr -d '=' | tr '+/' '-_'; }

health_ok() { curl -fsS --max-time 2 "$1" 2>/dev/null | grep -q '"ok":true'; }

wait_health() { # $1=url $2=seconds
  local deadline=$((SECONDS + $2))
  while [ $SECONDS -lt $deadline ]; do
    if health_ok "$1"; then return 0; fi
    sleep 0.5
  done
  return 1
}

# --- modo e porta do jogo ---------------------------------------------------
# PORT é definida pelo Railway (a porta pública do serviço). Se existir,
# o RageZone escuta nela; senão, usa 8899 (docker-compose / local).
GAME_PORT="${PORT:-8899}"
# ETERNAL_MODE: "single" (só RageZone) ou "full" (coordenador + 2 reinos).
# Padrão: "single" quando há PORT (Railway, 0,5 GB de RAM), "full" quando
# não há (docker-compose / local, onde há RAM suficiente).
if [ -z "${ETERNAL_MODE:-}" ]; then
  if [ -n "${PORT:-}" ]; then
    ETERNAL_MODE="single"
  else
    ETERNAL_MODE="full"
  fi
fi
echo "Modo: $ETERNAL_MODE (porta do jogo: $GAME_PORT)"

# --- URL pública do reino (Railway) -----------------------------------------
# O cliente busca a lista de servidores e o login em LOCAL_REALM.baseUrl
# (realms.local.json), que no repo é http://127.0.0.1:8899. No Railway isso
# faz o jogo tentar conectar no localhost do celular e mostrar
# "Network exception. Please log in again." — sem nem tentar o servidor.
# Quando há PORT (Railway), aponta o baseUrl do reino para o domínio
# público, para que siteConfig.json, /order/ (loginUrl/webUrl) e o CSP
# usem a URL pública. Sem PORT (local / docker-compose) nada muda.
if [ -n "${PORT:-}" ]; then
  PUBLIC_DOMAIN="${RAILWAY_PUBLIC_DOMAIN:-${ETERNAL_PUBLIC_URL:-eternal-legends-production.up.railway.app}}"
  PUBLIC_DOMAIN="${PUBLIC_DOMAIN#https://}"
  PUBLIC_DOMAIN="${PUBLIC_DOMAIN#http://}"
  PUBLIC_DOMAIN="${PUBLIC_DOMAIN%/}"
  REALM_ID_FOR_URL="${WARTUNE_REALM_ID:-ragezone}"
  echo "URL pública do reino: https://$PUBLIC_DOMAIN (reino $REALM_ID_FOR_URL)"
  PUBLIC_DOMAIN="$PUBLIC_DOMAIN" REALM_ID_FOR_URL="$REALM_ID_FOR_URL" REALM_CONFIG="$REALM_CONFIG" "$NODE_BIN" <<'EOF'
const fs = require('fs');
const configPath = process.env.REALM_CONFIG;
const realmId = (process.env.REALM_ID_FOR_URL || 'ragezone').toLowerCase();
const publicUrl = `https://${process.env.PUBLIC_DOMAIN}`;
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const realm = (config.realms || []).find((r) => String(r.id).toLowerCase() === realmId);
if (!realm) {
  console.error(`Reino ${realmId} não encontrado em ${configPath}; baseUrl não alterado.`);
  process.exit(0);
}
if (realm.baseUrl !== publicUrl) {
  realm.baseUrl = publicUrl;
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`baseUrl do reino ${realmId} ajustado para ${publicUrl}`);
} else {
  console.log(`baseUrl do reino ${realmId} já é ${publicUrl}`);
}
EOF
  # O socket do jogo (/ws/game) também é anunciado pelo servidor via
  # WS_URL = ws://HOST:PORT — no Railway isso dá ws://0.0.0.0:8080, um
  # endereço de escuta inválido para conectar. Aponta para a URL pública
  # (wss, sem porta — o domínio público é 443) para que o cliente conecte.
  PUBLIC_WS_URL="wss://$PUBLIC_DOMAIN"
  echo "URL pública do socket do jogo: $PUBLIC_WS_URL"
fi

# --- seed dos bancos -------------------------------------------------------
# O volume montado em /app/server/data esconde o conteúdo da imagem. Por
# isso o Dockerfile preserva uma cópia em /app/server/data-seed.
# Se /app/server/data estiver vazio (volume novo), copia todo o seed.
# Se já tiver conteúdo (ex.: bancos criados por migration), copia só os
# arquivos-semente que ainda faltam — sem sobrescrever bancos/progresso.
# Isso é necessário porque o servidor exige arquivos de dados na
# inicialização (ex.: wtu-calendar-history.json, exigido por
# server/admin/event-activity-roster.js); sem eles, nem sobe.
# (Com named volume, o Docker já popula o volume com o conteúdo da imagem;
# neste caso o teste abaixo não copia nada.)
# No Railway, o repositório não inclui os bancos (binário); o volume começa
# vazio e o servidor cria o esquema por migration na abertura (banco zerado).
if [ -d "$SEED_DIR" ] && [ -n "$(ls -A "$SEED_DIR" 2>/dev/null)" ]; then
  if [ -z "$(ls -A "$DATA_DIR" 2>/dev/null)" ]; then
    echo "Banco vazio — copiando seed de $SEED_DIR ..."
    cp -a "$SEED_DIR/." "$DATA_DIR/"
  else
    for f in "$SEED_DIR"/*; do
      [ -e "$f" ] || continue
      base="$(basename "$f")"
      if [ ! -e "$DATA_DIR/$base" ]; then
        echo "Seed ausente — copiando $base ..."
        cp -a "$f" "$DATA_DIR/"
      fi
    done
  fi
else
  echo "Banco vazio e sem seed — o servidor criará o esquema por migration."
fi

echo "Node: $($NODE_BIN --version) em $NODE_BIN"

# Host de escuta: 0.0.0.0 no container (externo). Pode ser sobrescrito por env.
COORD_HOST="${WARTUNE_COORDINATOR_HOST:-0.0.0.0}"
COORD_PORT="${WARTUNE_COORDINATOR_PORT:-8900}"
REALM_HOST="${WARTUNE_HOST:-0.0.0.0}"
COORD_URL="${WARTUNE_COORDINATOR_URL:-http://127.0.0.1:8900}"

start_realm() { # $1=id $2=port $3=admin_port $4=token $5=shutdown_token $6=mode
  local id="$1" port="$2" admin_port="$3" token="$4" shutdown_token="$5" mode="$6"
  echo "Iniciando reino $id (porta $port, admin $admin_port, modo $mode)..."
  CLIENT_PROTOCOL_VERSION="${CLIENT_PROTOCOL_VERSION:-4.2.0.0}" \
  CLIENT_ASSET_VERSION="${CLIENT_ASSET_VERSION:-4.2.1.0}" \
  LOCAL_GEM_MAZE_TEST_MODE=0 \
  WARTUNE_REALM_CONFIG_FILE="$REALM_CONFIG" \
  WARTUNE_REALM_MODE="$mode" \
  WARTUNE_REALM_ID="$id" \
  WARTUNE_HOST="$REALM_HOST" \
  WARTUNE_PORT="$port" \
  WARTUNE_PUBLIC_WS_URL="${PUBLIC_WS_URL:-}" \
  WARTUNE_ADMIN_PORT="$admin_port" \
  WARTUNE_DATA_DIR="$DATA_DIR" \
  WARTUNE_LOG_DIR="$LOG_DIR/$id" \
  WARTUNE_COORDINATOR_URL="$COORD_URL" \
  WARTUNE_INTERREALM_TOKEN="$token" \
  WARTUNE_SUPERVISOR_SHUTDOWN_TOKEN="$shutdown_token" \
  "$NODE_BIN" "$SERVER_DIR/index.js" &
  echo $!
}

# CWD = /app, para servir os arquivos do cliente.
cd "$APP_DIR" || exit 1
mkdir -p "$LOG_DIR/ragezone" "$LOG_DIR/ragezone1"

if [ "$ETERNAL_MODE" = "single" ]; then
  # --- modo single: só o RageZone (Railway Free, 0,5 GB de RAM) ------------
  # Sem coordenador e sem RageZone1. O reino roda sem multi-reino
  # (WARTUNE_REALM_MODE != 'multi'), então não precisa de coordenador.
  RAGEZONE_TOKEN="$(gen_token)"
  RAGEZONE_SHUTDOWN_TOKEN="$(gen_token)"
  # Em modo single, não há coordenador: a URL fica vazia (o servidor
  # ignora o coordenador quando o modo não é 'multi').
  COORD_URL=""
  RAGEZONE_PID="$(start_realm ragezone "$GAME_PORT" 8080 "$RAGEZONE_TOKEN" "$RAGEZONE_SHUTDOWN_TOKEN" "single")"

  if ! wait_health "http://127.0.0.1:$GAME_PORT/health" 30; then
    echo "ERRO: RageZone não ficou saudável em 30s." >&2
    kill "$RAGEZONE_PID" 2>/dev/null || true
    exit 1
  fi
  echo
  echo "RageZone  ($GAME_PORT, admin 8080): PID $RAGEZONE_PID"
  echo "Cliente: http://0.0.0.0:$GAME_PORT/"

  # --- supervisão: se o processo cair, para o container ---------------------
  wait "$RAGEZONE_PID"
  echo "O processo do servidor terminou — parando o container." >&2
  exit 1
fi

# --- modo full: coordenador + 2 reinos (docker-compose / local) -------------
# --- tokens (como o .ps1 gera: 32 bytes aleatórios em base64url) ------------
RAGEZONE_TOKEN="$(gen_token)"
RAGEZONE1_TOKEN="$(gen_token)"
COORD_SHUTDOWN_TOKEN="$(gen_token)"
RAGEZONE_SHUTDOWN_TOKEN="$(gen_token)"
RAGEZONE1_SHUTDOWN_TOKEN="$(gen_token)"
TOKEN_MAP="{\"ragezone\":\"$RAGEZONE_TOKEN\",\"ragezone1\":\"$RAGEZONE1_TOKEN\"}"

# --- 1. coordenador ---------------------------------------------------------
echo "Iniciando coordenador ($COORD_PORT)..."
WARTUNE_REALM_CONFIG_FILE="$REALM_CONFIG" \
WARTUNE_COORDINATOR_HOST="$COORD_HOST" \
WARTUNE_COORDINATOR_PORT="$COORD_PORT" \
WARTUNE_COORDINATOR_DATA_FILE="$DATA_DIR/interrealm.sqlite" \
WARTUNE_COORDINATOR_REALM_TOKENS="$TOKEN_MAP" \
WARTUNE_COORDINATOR_SHUTDOWN_TOKEN="$COORD_SHUTDOWN_TOKEN" \
"$NODE_BIN" "$SERVER_DIR/interrealm-coordinator.js" &
COORD_PID=$!

if ! wait_health "http://127.0.0.1:$COORD_PORT/health" 15; then
  echo "ERRO: coordenador não ficou saudável em 15s." >&2
  kill "$COORD_PID" 2>/dev/null || true
  exit 1
fi
echo "Coordenador OK (PID $COORD_PID)."

# --- 2. reinos --------------------------------------------------------------
RAGEZONE_PID="$(start_realm ragezone  8899 8080 "$RAGEZONE_TOKEN"  "$RAGEZONE_SHUTDOWN_TOKEN" "multi")"
RAGEZONE1_PID="$(start_realm ragezone1 8901 8081 "$RAGEZONE1_TOKEN" "$RAGEZONE1_SHUTDOWN_TOKEN" "multi")"

ok=1
wait_health "http://127.0.0.1:8899/health" 30 || { echo "ERRO: RageZone não ficou saudável em 30s." >&2; ok=0; }
wait_health "http://127.0.0.1:8901/health" 30 || { echo "ERRO: RageZone1 não ficou saudável em 30s." >&2; ok=0; }
[ "$ok" -eq 1 ] || { kill "$COORD_PID" "$RAGEZONE_PID" "$RAGEZONE1_PID" 2>/dev/null || true; exit 1; }

echo
echo "RageZone  (8899, admin 8080): PID $RAGEZONE_PID"
echo "RageZone1 (8901, admin 8081): PID $RAGEZONE1_PID"
echo "Coordenador (8900):           PID $COORD_PID"
echo "Cliente: http://0.0.0.0:8899/"

# --- supervisão: se qualquer processo cair, para o container ---------------
# (o orquestrador reinicia — restart: unless-stopped no compose).
wait -n
echo "Um processo do servidor terminou — parando o container." >&2
kill "$COORD_PID" "$RAGEZONE_PID" "$RAGEZONE1_PID" 2>/dev/null || true
exit 1
