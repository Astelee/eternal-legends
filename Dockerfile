# Eternal Legends (Wartune Ultra) — servidor Node.js
# Build context: este repositório (server/ + cliente, SEM res/ de 15 GB).
# O servidor NÃO inclui os assets do jogo (res/); eles ficam no object storage
# (ver README-DEPLOY.md). Sem o redirect de assets, o cliente não carrega
# os arquivos do jogo — o redirect ainda precisa ser implementado.
FROM node:24-bookworm-slim

# curl é usado pelo entrypoint para checar /health
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copia cliente (index.html, gameindex.js, js/, libs/) + servidor (server/)
COPY . /app

# Preserva os bancos-semente: se um volume for montado em /app/server/data,
# ele esconde o conteúdo da imagem; o entrypoint copia o seed quando vazio.
RUN cp -a /app/server/data /app/server/data-seed \
    && chmod +x /app/entrypoint.sh \
    && mkdir -p /app/logs /app/server/data

# Portas do jogo (ver README-DEPLOY.md)
# 8899 jogo (RageZone) · 8080 admin RageZone · 8900 coordenador
# 8901 jogo (RageZone1) · 8081 admin RageZone1
EXPOSE 8899 8080 8900 8901 8081

# O servidor precisa escutar em 0.0.0.0 para aceitar conexões externas.
# (WARTUNE_HOST / WARTUNE_COORDINATOR_HOST são lidos pelo entrypoint;
#  o padrão aqui é 0.0.0.0, diferente do 127.0.0.1 do start-server.sh local.)
ENV WARTUNE_HOST=0.0.0.0 \
    WARTUNE_COORDINATOR_HOST=0.0.0.0 \
    WARTUNE_COORDINATOR_PORT=8900 \
    CLIENT_PROTOCOL_VERSION=4.2.0.0 \
    CLIENT_ASSET_VERSION=4.2.1.0 \
    NODE_ENV=production

CMD ["bash", "/app/entrypoint.sh"]
