# Eternal Legends — Deploy do servidor (Wartune Ultra)

Repositório de deploy do servidor privado **Eternal Legends** (Wartune Ultra).
Contém **só o código do servidor + o cliente HTML5 + a configuração de deploy**.
**NÃO contém os 15 GB de assets do jogo (`res/`)** — eles ficam no object storage
(ver "Arquitetura" abaixo). Nunca suba `res/` para o GitHub.

## Estado atual (leia antes de implantar) — 2026-12-26

**O que funciona:**
- O servidor **roda no Linux sem mudar código** (verificado 2026-12-25 e
  novamente 2026-12-26): coordenador + 2 reinos, `GET /health` OK nos três,
  página do cliente `GET /` 200 (27.740 bytes), `/admin` e `/admin-ultra` 200,
  rotas de auth existem, WebSocket `/ws/*` 101, banco íntegro.
- Este repositório está pronto para build Docker (Dockerfile + compose +
  entrypoint com auto-start e supervisão dos 3 processos).
- O `Dockerfile` **não foi testado com build aqui** (não há Docker nesta VM),
  então o primeiro build precisa ser validado no host de destino.

**O que NÃO está resolvido (não declare funcionando sem ler isto):**

1. **Nenhuma hospedagem gratuita, sem cartão e sempre ligada atende a tudo.**
   Verificação feita na documentação oficial atual (26/12/2026):
   - **serv00** (mais próxima): sem cartão, sem sleep, disco persistente,
     Node 24 — mas só **3 portas TCP** (o jogo precisa de 5) e **512 MB de RAM**.
   - **Railway Free**: sem cartão, volume persistente, TCP Proxy — mas
     **dorme após 5–10 min** sem tráfego e o crédito de US$ 5/mês cobre ~1
     serviço 24/7, não os 3–5 processos.
   - **Render Free**: sem cartão, mas dorme após 15 min, disco efêmero
     (SQLite seria perdido) e só 1 porta HTTP pública por serviço.
   - **Fly.io**: sem cartão a máquina é parada após 5 min; com cartão, US$ 5/mês.
   - **Koyeb**: exige cartão + dorme após 1 h + sem volume persistente no free.
   - **Oracle Always Free** (tecnicamente ideal: VM 2 OCPU/12 GB, 200 GB,
     qualquer porta, sem sleep): **exige cartão** — o Diego já disse que não
     consegue criar a conta. Bloqueado na prática.
   - **Google Cloud / AWS**: exigem cartão (e expiram: trial 90 dias / 6 meses).
   - **GitHub Codespaces / Hugging Face**: dormem e não são hosting de produção.
   - **Conclusão**: sem cartão, não há hospedagem sempre ligada que cubra as
     5 portas + disco persistente + RAM suficiente. A mais próxima é a serv00
     (faltar 2 portas + RAM no limite) ou a Railway (dorme). Ver seção
     "O que o Diego precisa fazer".

2. **Os 15,9 GB de assets NÃO têm URL pública gratuita sem cartão.**
   Verificação feita na documentação oficial atual (26/12/2026):
   - Armazenar 15,9 GB de graça e sem cartão é possível (buckets privados),
     mas **servir por URL pública direta exige verificação de pagamento** em
     todos os provedores verificados: R2 (método de pagamento obrigatório),
     B2 (pequeno pagamento p/ liberar o 1º bucket público), Tigris
     (verificação p/ bucket público), Filebase (público só no pago).
   - **Plano A (sem cartão, frágil)**: buckets privados + URLs pré-assinadas
     geradas pelo servidor — B2 (10 GB, `animation/` parte 1) + Tigris
     (5 GB, `animation/` resto + `beta/`) + Filebase (5 GB, `release/`).
     Limites que estrangulam: Filebase só 10 GB de banda/mês; Tigris só
     100 mil GETs/mês; B2 egress direto só 30 GB/mês (ilimitado via CDN
     parceiro, mas exige bucket público ou Worker proxy).
   - **Plano B (uma autorização mínima, recomendado)**: B2 sozinho —
     armazenamento ~US$ 0,04/mês (só o excedente a 10 GB) + um pagamento
     único de ~US$ 1 (não confirmado oficialmente) p/ liberar o bucket
     público; ou R2 sozinho — ~US$ 0,11/mês + cadastrar método de pagamento.
     Oracle sozinho cobriria tudo (20 GB), mas exige cartão (bloqueado).
   - **Conclusão**: para URL pública direta e permanente, falta a autorização,
     não o espaço. Sem ela, só o Plano A (privado + presigned), que não escala
     para muitos jogadores.

3. **O redirect de assets NÃO está implementado.**
   Este repositório **não inclui `res/` completo** (só os dados que o
   servidor exige na inicialização — ver abaixo). O servidor, como está,
   serve os assets de mídia (animation etc.) a partir do `res/` local.
   Sem o resto de `res/` no host e sem o redirect, **o cliente abre a
   página mas não carrega os arquivos do jogo (404 nos assets)**. O
   redirect (servidor devolve URL do object storage, ou proxy reverso
   para `/res/*`) precisa que seja confirmado como o cliente resolve as
   URLs dos assets — essa confirmação depende de exame do código do
   servidor/cliente, que **não pôde ser concluído neste trabalho**.
   Não implemente um redirect "adivinhado" sem confirmar o padrão de URL.
   Ver "Pendência: redirect de assets".

   **Correção importante (2026-12-26): o `res/` NÃO pode ser excluído
   por inteiro.** O servidor exige na inicialização (sem eles, nem sobe):
   - o bundle registrado para 4.2.1.0
     (`artifacts/official-4.2.1.0-2026-12-06/files/js/bundle_release-6476d7123a.js`, 11 MB);
   - as tabelas de config (`res/release/config/`, 341 MB, 317 arquivos,
     ~170 tabelas carregadas na inicialização);
   - os release-config oficiais (`artifacts/official-4.2-2026-11-24/release-config/`,
     221 MB, e `artifacts/official-4.2.1.0-2026-12-06/release-config/`, 65 MB);
   - os mapas (`res/animation/maps/`, 12 MB).
   Por isso este repositório tem ~1,2 GB. Só o resto de `res/`
   (animation 14 GB etc., mídia que o cliente baixa em tempo de execução)
   fica no object storage (redirect pendente).

## Arquitetura (alvo)

```
Jogador (APK Android / navegador)
   │  HTTP + WebSocket
   ▼
Servidor do jogo (Node.js, pequeno: ~550 MB)
   ├─ RageZone      :8899 (jogo) / :8080 (admin) — game.sqlite
   ├─ RageZone1     :8901 (jogo) / :8081 (admin) — main1.sqlite
   └─ Coordenador   :8900 — interrealm.sqlite
   │  (auto-start, restart: unless-stopped, bancos em volume persistente)
   │
   │  assets sob demanda (redirect / manifesto)
   ▼
Object storage (15,9 GB, fora do servidor)
   ├─ animation/  14 GB
   ├─ release/    1,7 GB
   └─ beta/       179 MB
   (Plano A: B2 + Tigris + Filebase, privados + presigned;
    Plano B: B2 ou R2 sozinho, público, com 1 autorização mínima)
```

- **Nada é removido**: nenhum personagem, equipamento, habilidade ou animação
  é cortado para caber. Os 15,9 GB vão inteiros para o object storage.
- **Download automático**: o cliente pede os arquivos quando precisa (como já
  faz hoje a partir do servidor); com o redirect, ele baixa do object storage.
- **O servidor não depende do celular/computador do Diego**: roda na nuvem,
  com auto-start, e o APK aponta para a URL pública dele.

## O que há neste repositório

| Arquivo | O quê |
|---|---|
| `index.html`, `gameindex.js`, `js/`, `libs/` | Cliente HTML5 (LayaAir), ~95 MB |
| `server/` | Backend Node.js (index.js, interrealm-coordinator.js, 430 módulos). Os bancos SQLite locais NÃO vão para o git (binário); no Docker local vão como seed, no Railway o servidor cria o esquema por migration (banco zerado). |
| `res/release/config/` (341 MB) + `res/animation/maps/` (12 MB) | Dados que o servidor EXIGE na inicialização (tabelas de config e mapas). |
| `artifacts/official-4.2.1.0-2026-12-06/files/js/bundle_release-6476d7123a.js` (11 MB) + `artifacts/official-*/release-config/` (286 MB) | Bundle registrado para 4.2.1.0 e release-config oficiais (exigidos na inicialização). |
| `Dockerfile` | Imagem Node 24, sem dependências a instalar |
| `docker-compose.yml` | Serviço único (coordenador + 2 reinos), restart automático, volumes p/ dados e logs |
| `entrypoint.sh` | Inicia o servidor; usa `$PORT` (Railway) e `ETERNAL_MODE` (`single` = só RageZone, `full` = coordenador + 2 reinos). Supervisiona os processos (se um cair, o container para e o orquestrador reinicia). |
| `railway.json` | Config do Railway (builder Dockerfile, restart on-failure). |
| `.dockerignore` / `.gitignore` | Excluem o resto de `res/` (animation etc.) e de `artifacts/`, mas incluem os dados obrigatórios acima. |
| `README-DEPLOY.md` | Este arquivo |
| `README-RAILWAY.md` | Deploy no Railway (temporário) — passo a passo. |

**Não incluído (de propósito)**: o resto de `res/` (animation 14 GB etc. —
mídia que o cliente baixa em tempo de execução, vai para o object storage),
o resto de `artifacts/` (1,8 GB menos os arquivos obrigatórios acima),
`Wartune_Ultra.rar` (14,7 GB), os bancos SQLite (binário; o servidor cria
o esquema por migration) e os logs. O pacote original continua em
`~/workspace/wartune-ultra/` (extraído em `extracted/`).

## Como rodar (local / teste)

Pré-requisito: Docker + Docker Compose no host. (Não há Docker nesta VM;
o build ainda não foi validado aqui.)

```bash
# Na raiz deste repositório:
docker compose up --build -d
# Verificar:
curl http://127.0.0.1:8900/health   # coordenador
curl http://127.0.0.1:8899/health   # RageZone
curl http://127.0.0.1:8901/health   # RageZone1
curl -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8899/  # cliente (200)
# Logs:
docker compose logs -f
# Parar:
docker compose down
```

Sem Docker, o start direto (Linux, já verificado) é:
`bash ~/workspace/wartune-ultra/start-server.sh`
(parar: `bash ~/workspace/wartune-ultra/stop-server.sh`).

## Portas e variáveis de ambiente

| Processo | Porta jogo | Porta admin | Banco |
|---|---|---|---|
| Coordenador | 8900 | — | `server/data/interrealm.sqlite` |
| RageZone | 8899 | 8080 | `server/data/game.sqlite` |
| RageZone1 | 8901 | 8081 | `server/data/main1.sqlite` |

Variáveis relevantes (ver `entrypoint.sh`):
- `WARTUNE_HOST` (padrão `0.0.0.0` no container) e
  `WARTUNE_COORDINATOR_HOST` (padrão `0.0.0.0`) — escuta externa.
- `WARTUNE_COORDINATOR_URL` (padrão `http://127.0.0.1:8900` — mesmo container).
- `CLIENT_PROTOCOL_VERSION=4.2.0.0`, `CLIENT_ASSET_VERSION=4.2.1.0`.
- Tokens inter-reino e de shutdown são gerados aleatoriamente a cada boot
  (não fixe tokens em arquivo no repositório).

**Bancos**: `server/data/*.sqlite` precisam persistir (contas e progresso).
No compose, vão para o volume `wartune-data`. Na primeira subida com volume
vazio, o entrypoint copia os bancos-semente da imagem (`data-seed/`).
Os bancos-semente são os do pacote (incluem as contas de teste do autor,
ex.: Ruby, nível 160). Se preferir começar zerado, apague o conteúdo do
volume antes da primeira subida — o servidor roda migrations na abertura.

## Pendência: redirect de assets

Para o jogo completo, o cliente precisa baixar `res/` do object storage.
O que falta:
1. Confirmar como o cliente resolve as URLs dos assets (base vinda do
   servidor, config ou caminho relativo) e qual é o padrão de URL servido
   hoje (ex.: `/res/...`).
2. Implementar o redirect: (a) o servidor responde com a URL do object
   storage (manifesto/presigned), ou (b) um proxy reverso na frente do
   servidor redireciona `/res/*` para o bucket público.
3. Configurar CORS nos buckets para a origem do jogo.
4. Testar de verdade: abrir o jogo pela URL pública e confirmar que os
   assets baixam e o mundo abre.

Sem isso, **não declare que o jogo está funcionando** — o servidor sobe,
mas os assets não carregam.

## O que o Diego precisa fazer

Nada foi criado em nome dele e nenhuma credencial dele foi usada. Para
implantar, ele precisa:

1. **Escolher a hospedagem** (nenhuma gratuita sem cartão é perfeita):
   - **Opção mais próxima sem cartão: serv00** — criar conta em
     https://www.serv00.com/ (só e-mail; cadastro com revisão manual).
     Limite: só 3 portas (o jogo precisa de 5) e 512 MB de RAM — será
     preciso juntar serviços atrás de um proxy ou reduzir portas, e a RAM
     fica no limite.
   - **Ou Railway Free** — criar conta em https://railway.app/ (sem cartão).
     Limite: dorme após 5–10 min sem tráfego; o 1º jogador após o silêncio
     espera o wake-up; o crédito cobre ~1 serviço 24/7.
   - **Ideal (se um dia puder): Oracle Always Free** — criar conta em
     https://cloud.oracle.com/ (exige cartão p/ verificação). VM 2 OCPU/
     12 GB, 200 GB, qualquer porta, sem sleep.
2. **Escolher o armazenamento dos assets**:
   - **Sem cartão (frágil)**: criar contas em Backblaze B2, Tigris e
     Filebase e subir os 15,9 GB divididos (Plano A) — com os limites de
     banda/requisições acima.
   - **Recomendado (1 autorização mínima)**: Backblaze B2 — criar conta,
     fazer o pequeno pagamento (~US$ 1, a confirmar no console) p/ liberar
     o 1º bucket público e hospedar tudo lá (~US$ 0,04/mês); ou Cloudflare
     R2 — cadastrar um método de pagamento e hospedar tudo lá (~US$ 0,11/mês).
3. **Avisar quando as contas existirem** para: subir o código, configurar
   o redirect de assets, validar o primeiro build e testar a URL pública
   de verdade (servidor + download de assets + abertura do jogo).

## Testes já feitos (nesta VM, 2026-12-26)

- **Start do servidor: PASSOU.** `bash start-server.sh` subiu coordenador
  (PID 3780) + RageZone (3797) + RageZone1 (3799); `/health` OK nos três
  (`onlineRealms: 2`); `GET /` 200 (27.740 bytes). Node v24.22.1.
- **Build Docker: NÃO TESTADO** (não há Docker nesta VM).
- **Conexão externa via URL pública: BLOQUEADO** — não há host implantado
  nem URL pública (a VM só tem IP CGNAT e túneis são bloqueados).
- **Download de assets do object storage: BLOQUEADO** — não há contas de
  storage nem redirect implementado.
- **Abertura do jogo pela URL pública: BLOQUEADO** — depende dos dois itens
  acima.
