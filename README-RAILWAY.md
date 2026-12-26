# Eternal Legends — Deploy no Railway (temporário)

Deploy temporário do servidor **Eternal Legends** (Wartune Ultra) no
**Railway Free**, enquanto a conta da **serv00** (hospedagem definitiva,
sem cartão e sem sleep) aguarda aprovação.

> **O Railway é temporário.** O serviço gratuito dorme após 5–10 min sem
> tráfego (o 1º jogador após o silêncio espera o wake-up) e o crédito de
> US$ 5/mês cobre ~1 serviço. Quando a serv00 for aprovada, o deploy muda
> para lá (ver `README-DEPLOY.md`).

> **⚠️ Bloqueio — o repositório GitHub ainda não existe.** O conector
> GitHub (App `meta-muse-ai`) **não tem permissão para criar
> repositórios** (a criação falhou com 403) e **não consegue enviar o
> código** (o `push_files` aceita no máximo 16 MB por envio, e este
> repositório tem ~1,2 GB). Ou seja: o `Astelee/eternal-legends` ainda
> **não existe** e o código ainda **não está no GitHub**. O passo a
> passo abaixo (seções 1–6) só funciona **depois** que o repositório
> for criado (pela interface web do GitHub) e o código for enviado
> (via `git push`, que precisa de uma credencial — o subagente não tem
> acesso a ela). Sem isso, o Railway não tem de onde puxar o código e
> o deploy não acontece. A configuração de deploy (este repositório
> local, em `~/workspace/wartune-ultra/repo/`) está pronta e o modo
> single foi validado — falta só a publicação no GitHub.

## O que roda no Railway (modo single)

Um único serviço (um container) com **só o reino RageZone**, sem
coordenador e sem RageZone1. Motivo: o servidor completo (coordenador +
2 reinos) usa **~1 GB de RAM medido** (coordenador ~100 MB + cada reino
~450 MB), e o Railway Free dá só **0,5 GB por serviço**. Só o RageZone
usa ~460–540 MB e fica no limite. O reino roda em modo single
(`WARTUNE_REALM_MODE` diferente de `'multi'`), então os recursos
inter-reino ficam desligados; o jogo (login, missões, batalhas, campanhas)
funciona normalmente no RageZone. **Nenhum conteúdo é removido.**

> **Validação do modo single (2026-12-26, nesta VM):** um reino RageZone
> sozinho, a partir deste repositório, com banco zerado, respondeu
> `/health` OK (`interRealm.enabled: false`), página do jogo 200
> (27.740 bytes) e `/admin` 200, e criou os bancos por migration.
> RSS medido do reino single: ~515 MB (limite do Railway Free: 512 MB).
> **É borderline** — pode caber, mas pode ser encerrado por falta de
> memória, principalmente com jogadores conectados. Se o Railway
> encerrar o serviço por memória, a saída é um plano com mais RAM
> (pago) ou a serv00 (512 MB, também no limite — ver README-DEPLOY.md).

- **Porta pública:** a que o Railway definir na variável `PORT`
  (o `entrypoint.sh` usa `$PORT` como porta do RageZone). O cliente e o
  WebSocket usam a URL pública do serviço (ex.:
  `https://eternal-legends.up.railway.app/`).
- **Internos (não públicos):** coordenador (8900), RageZone1 (8901) e
  admins (8080, 8081) — não são expostos no Railway (só 1 porta pública
  por serviço).
- **Banco zerado:** este repositório **não inclui os bancos SQLite**
  (binário, e o conector GitHub não envia binário). Na 1ª subida o
  servidor cria o esquema por migration e começa zerado (sem as contas
  de teste do autor). Os dados ficam no volume do Railway (ver passo 4).
- **Dados obrigatórios no repositório:** o servidor **exige** na
  inicialização (sem eles, nem sobe): o bundle registrado para 4.2.1.0
  (`artifacts/.../bundle_release-6476d7123a.js`, 11 MB), as tabelas de
  config (`res/release/config/`, 341 MB) e os release-config oficiais
  (`artifacts/official-4.2-2026-11-24/release-config/`, 221 MB, e
  `artifacts/official-4.2.1.0-2026-12-06/release-config/`, 65 MB) e os
  mapas (`res/animation/maps/`, 12 MB). Por isso o repositório tem
  ~1,2 GB — o `res/` **não** pode ser excluído por inteiro. O resto de
  `res/` (animation 14 GB etc.) fica no object storage (redirect pendente).

## Passo a passo (para o Diego)

### 1. Criar a conta no Railway
- Abra https://railway.app/ no navegador do celular.
- Toque em **"Login"** (ou "Start a New Project" → login) e escolha
  **"Login with GitHub"** (entrar com a conta GitHub **Astelee**).
  Não precisa de cartão de crédito no plano gratuito.
- Confirme o e-mail se o Railway pedir.

### 2. Criar o projeto a partir deste repositório
- No painel do Railway, toque em **"New Project"**.
- Escolha **"Deploy from GitHub repo"**.
- Selecione o repositório **`Astelee/eternal-legends`**.
  (Se ele não aparecer, autorize o Railway a acessar seus repositórios
  GitHub quando o Railway pedir.)
- O Railway detecta o `Dockerfile` e começa o build automaticamente.

### 3. Conferir as variáveis (o Railway já define `PORT`)
- Na tela do serviço, abra a aba **"Variables"**.
- O Railway já define `PORT` sozinho (é a porta pública). **Não mude.**
- O modo já é `single` por padrão quando há `PORT` (ver `entrypoint.sh`).
  Não precisa definir `ETERNAL_MODE`, a menos que queira forçar o modo
  `full` (só funciona com mais de 1 GB de RAM — plano pago).
- Não fixe tokens: o `entrypoint.sh` gera os tokens a cada boot.

### 4. Adicionar um volume para o banco (persistir contas/progresso)
- Na tela do serviço, abra a aba **"Settings"** (ou toque no serviço →
  **"Volumes"**) e adicione um volume.
- **Mount Path:** `/app/server/data`
- Sem o volume, os dados (contas e progresso) se perdem a cada redeploy.
  Com o volume, eles persistem.

### 5. Gerar o domínio público e testar
- Na tela do serviço, abra a aba **"Settings"** → **"Networking"** →
  **"Generate Domain"** (ou "Public Networking" → gerar domínio).
  O Railway cria uma URL como `https://eternal-legends.up.railway.app/`.
- Teste no navegador do celular:
  - `https://<seu-dominio>/health` — deve responder
    `{"ok":true,"service":"game-realm",...}`.
  - `https://<seu-dominio>/` — deve abrir a página do jogo (200).
- Se o serviço estiver dormindo (sem tráfego por 5–10 min), a 1ª
  requisição acorda o serviço (leva alguns segundos); recarregue a página.

### 6. Avisar quando estiver no ar
Me avise com a URL pública do Railway. Aí eu testo a conexão externa
(health + página) e deixo registrado para migrarmos para a serv00 quando
ela for aprovada.

## Arquivos deste repositório (relevantes ao Railway)

| Arquivo | O quê |
|---|---|
| `Dockerfile` | Imagem Node 24 (o Railway usa o Dockerfile para o build). |
| `railway.json` | Config do Railway (builder Dockerfile, restart on-failure). |
| `entrypoint.sh` | Inicia o servidor; usa `$PORT` e `ETERNAL_MODE` (single/full). |
| `docker-compose.yml` | Deploy local / serv00 futuro (modo full, 5 portas). |
| `server/` | Backend Node.js (sem os bancos — criados por migration). |
| `index.html`, `gameindex.js`, `js/`, `libs/` | Cliente HTML5 (LayaAir). |
| `res/release/config/` (341 MB), `res/animation/maps/` (12 MB) | Dados obrigatórios na inicialização. |
| `artifacts/.../bundle_release-6476d7123a.js` (11 MB) e `artifacts/official-*/release-config/` (286 MB) | Bundle registrado e release-config oficiais (obrigatórios na inicialização). |
| `server/data/.gitkeep` | Mantém o diretório `server/data/` no git (vazio). |
| `README-DEPLOY.md` | Guia completo (arquitetura, hospedagens, pendências). |
| `README-RAILWAY.md` | Este arquivo. |

## Limites do Railway Free (reais)

- **RAM:** 0,5 GB por serviço. O modo `single` (~460 MB) cabe; o modo
  `full` (~1 GB) **não cabe** e será encerrado por falta de memória.
- **Crédito:** US$ 5/mês. Um serviço de 0,5 GB rodando 24/7 consome
  cerca de US$ 5/mês — ou seja, o crédito cobre ~1 serviço.
- **Sleep:** dorme após 5–10 min sem tráfego; acorda na 1ª requisição.
- **Porta pública:** 1 por serviço (a do jogo). Admin e 2º reino ficam
  internos.
- **Disco:** volume persistente para o banco (configurar no passo 4).
