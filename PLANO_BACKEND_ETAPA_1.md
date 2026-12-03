# Plano da primeira etapa do backend Sintonia

Implementar back office local para criar canais e grades manuais, mantendo a interface da TV validada na LG. Executar um bloco por vez, na ordem abaixo. Este arquivo é o contrato de implementação para o Luna; não iniciar a integração com OpenAI nesta etapa.

## Escopo e decisões fechadas

- Back office próprio em `/admin/`; a TV continua em `/` no mesmo servidor, normalmente porta 3000.
- Login de desenvolvimento `admin` / `admin`, sessão e logout. Sem cadastro de usuários ou permissões por papel.
- Criar/listar canais; criar/consultar grades para uma data. Sem editar, excluir ou substituir grades salvas.
- Durante a montagem manual, pode adicionar, remover e reordenar vídeos antes de salvar. Não existe rascunho persistido nem etapa separada de publicação.
- Cada dia vai de 00:00 até 00:00 do dia seguinte em `America/Sao_Paulo`.
- Lista-base aceita entre 85.800 e 87.000 segundos, inclusive: 24 h ± 10 minutos.
- Normalizar a reprodução para 86.400 segundos: cortar o vídeo na virada; se faltar tempo, repetir o último vídeo quantas vezes necessário e cortar a última repetição no limite.
- Sem grade na data: reutilizar a grade salva mais recente ANTERIOR à data, ancorada à meia-noite da data solicitada. Nunca usar uma grade futura. Sem histórico: canal fora do ar.
- Preservar favoritos, fontes, temas, volume, controle remoto, modal, descrições e modo só vídeo. Abrir com play e som; respeitar o bloqueio de autoplay do navegador. O autoplay atual funcionou no Safari e na LG segundo o usuário.
- Fora de escopo: OpenAI, busca de vídeos por prompt, geração diária automática, prompts recorrentes, hospedagem pública e migração de favoritos para API. Não consumir créditos OpenAI.

## Estratégia para reduzir trabalho e consumo do Codex

- Manter JavaScript: CommonJS no servidor e scripts atuais na TV. Não converter o projeto para TypeScript nem substituir o servidor por outro framework.
- Padronizar Node.js 24 LTS; usar SQLite nativo `node:sqlite` sem ORM. O ambiente atual executa Node 24.22.3 com esse módulo disponível. Informar o requisito no README/package.json.
- Usar `@js-temporal/polyfill` para conversão entre data civil e instantes no fuso de Brasília; não inventar conversões dependentes do fuso do computador.
- React + Vite somente em `admin/`, sem biblioteca de componentes. Reaproveitar cores e ícones Material locais. O build administrativo fica em `dist/admin/`.
- `npm start` serve TV, API e o build administrativo na mesma origem. Documentar `npm run build:admin` antes do primeiro uso do painel; não criar um segundo backend.
- Sem Docker, PostgreSQL, Redis, filas, JWT, SDK OpenAI ou refatoração geral do player.
- Sem subagentes. Ler instruções AGENTS aplicáveis e apenas os arquivos relevantes ao bloco. Não executar novamente testes longos que já passaram sem uma alteração ou falha que justifique.
- Ao terminar um bloco: atualizar o checklist final deste arquivo e informar arquivos alterados, verificações realizadas e bloqueios reais. Não iniciar o bloco seguinte no mesmo turno.

## Mapa do projeto existente

| Arquivo | Papel e cuidado |
| --- | --- |
| `scripts/serve.cjs` | Servidor HTTP e estáticos; exporta `createServer(options)` usado pelos testes. Preservar esse contrato e injeções `key`/`fetcher`. |
| `scripts/video-metadata.cjs` | Consulta YouTube com chave no servidor e cache; já fornece duração ISO, descrição e outros campos. Estender sem quebrar `GET /api/videos/:id`. |
| `app/config.js` | Canais de demonstração e opções do controle. IDs atuais: `blender`, `bunny`, `sintel`. |
| `app/core.js` | Hoje resolve playlists circulares por tempo Unix. Isso NÃO representa uma grade por data de Brasília. |
| `app/app.js` | Inicialização, chamadas `Core.resolve`/`Core.schedule`, timeline, favoritos, relógio e trocas de vídeo. Integrar com API apenas no bloco 5. |
| `app/player.js` | Player YouTube validado. Não alterar sua implementação para criar o back office. |
| `app/favorites.js`, `app/appearance.js`, `app/styles.css` | Preferências e interface existentes. Preservar IDs e comportamento. |
| `scripts/build.cjs` | Empacotamento da TV. Separar o build do admin; não copiar painel/servidor para o pacote webOS. |
| `tests/*.test.cjs`, `tests/browser.py` | Testes Node e UI com YouTube simulado. Não alegar validação real da LG com esses testes. |

## Modelo de dados e invariantes

Criar módulos pequenos em `server/`: banco, datas, autenticação, normalização e repositório de programação. Banco padrão `data/sintonia.sqlite`; permitir banco temporário ou em memória nos testes. Ignorar `data/` no Git e nos pacotes de distribuição.

- `channels`: `id` textual estável, `number` único, `name`, `description`, `category`, `mark`, `color`, `created_at`. Exigir número e nome; fornecer valores padrão para os campos visuais opcionais que a TV já utiliza.
- `videos`: ID YouTube, título, canal de origem, descrição, duração original inteira positiva em segundos e instante da consulta. Metadados atualizados não podem deslocar uma grade já salva.
- `schedules`: ID, `channel_id`, `date` (`YYYY-MM-DD`), `base_duration_seconds`, `created_at`; restrição UNIQUE em `(channel_id, date)`.
- `schedule_items`: grade, posição, vídeo, duração original congelada, `start_second`, `end_second`, indicação de repetição para completar o dia. Índice de posição único por grade.
- Usar chaves estrangeiras e transações. Intervalos dos itens são `[início, fim)`, sem lacunas, sobreposições ou itens de duração zero. Primeiro início = 0; último fim = 86.400.
- A lista-base pode repetir IDs de vídeo. O cache de vídeos deduplica metadados; a grade NÃO deduplica ocorrências escolhidas pelo usuário.
- Salvar a grade e todos os itens em uma transação; datas duplicadas retornam 409 mesmo sob requisições simultâneas.
- Validar datas de calendário de verdade, incluindo anos bissextos; não aceitar `2026-02-30`. No exemplo `2026-12-04`, meia-noite de Brasília é `2026-12-04T03:00:00Z`.

## Contratos mínimos da API

Erros JSON no formato `{ "error": { "code": "...", "message": "..." } }` para as rotas novas. Preservar compatibilidade do endpoint de metadados existente.

| Método e rota | Contrato |
| --- | --- |
| `POST /api/admin/login` | `{username,password}`; 200 com cookie de sessão ou 401. |
| `GET /api/admin/session` | Usuário autenticado ou 401. |
| `POST /api/admin/logout` | Invalida sessão e cookie. |
| `GET /api/channels` | Público, retorna `{channels:[...]}` na ordem do número do canal. |
| `POST /api/admin/channels` | Cria canal; retorna 201 ou 409 por número duplicado. |
| `POST /api/admin/videos/resolve` | `{urls:[...]}`; extrai IDs, valida e consulta metadados. Retorna resultados por URL com erros individuais; preserva ordem e repetições. |
| `POST /api/admin/channels/:id/schedules` | `{date,videoIds:[...]}`; ignora durações vindas do cliente, calcula usando dados verificados e salva grade normalizada. |
| `GET /api/channels/:id/schedule?date=YYYY-MM-DD` | Público, devolve grade efetiva com indicação de repetição; canal inexistente = 404; canal sem histórico = 200 com `offAir:true` e `items:[]`. |

Exemplo da resposta de programação pública:

```json
{
  "channelId": "blender",
  "requestedDate": "2026-12-04",
  "sourceDate": "2026-12-03",
  "isFallback": true,
  "offAir": false,
  "timeZone": "America/Sao_Paulo",
  "dayStart": "2026-12-04T03:00:00Z",
  "dayEnd": "2026-12-05T03:00:00Z",
  "serverNow": "2026-12-04T15:00:00Z",
  "items": []
}
```

O array `items` de uma grade no ar contém `{position, videoId, title, author, description, sourceDurationSeconds, startSecond, endSecond, isRepeat}`. O exemplo omite os itens apenas para abreviar. Retornar os offsets do dia solicitado, inclusive no fallback. Nome do canal virtual e autor do vídeo são campos diferentes.

Sessões: token aleatório guardado no servidor, cookie HttpOnly/SameSite=Strict, expiração, logout. HTTP local não usa cookie Secure. Todas as escritas administrativas exigem sessão, JSON e origem compatível com a do app; sem CORS permissivo para administração. Não criar tabela de usuários nesta etapa.

## Bloco 1 — Banco e regras de programação

**Ler:** este plano, `package.json`, `.gitignore`, `app/core.js` apenas como referência. **Criar:** módulos de banco/datas/normalização e testes Node.

1. Declarar Node 24 e configurar SQLite persistente, migração inicial versionada e banco injetável para testes.
2. Implementar função pura de normalização e helper de data de Brasília. Não chamar YouTube, abrir servidor ou alterar a TV neste bloco.
3. Criar teste de persistência: gravar, fechar e reabrir banco temporário.

**Aceite:** testar lista vazia, duração zero, 85.799 rejeitado, 85.800 aceito, 86.400 exato, 87.000 aceito, 87.001 rejeitado, última ocorrência cortada e falta maior que a duração do último vídeo (várias repetições). Testar data inválida e virada 23:59:59/00:00. Executar testes novos e `npm test` uma vez.

## Bloco 2 — Login, canais e resolução de URLs

**Ler:** `scripts/serve.cjs`, `scripts/video-metadata.cjs` e testes correspondentes. **Alterar:** servidor; **criar:** rotas/sessões e testes de integração HTTP.

1. Preservar estáticos da TV e `GET /api/videos/:id`; aceitar banco/relógio injetados no servidor sem criar banco real nos testes antigos.
2. Implementar sessão admin/admin e listagem/criação de canais. API pública de leitura deve funcionar sem login na TV.
3. Aceitar URLs `youtube.com/watch?v=`, `youtu.be/` e `youtube.com/shorts/`; rejeitar hosts estranhos e IDs inválidos. Esta etapa não importa playlists.
4. Estender o serviço de metadados para duração numérica e possibilidade de incorporação. Aceitar vídeos de duração conhecida, incluindo Shorts; não permitir lives em andamento sem duração definida. Não aceitar duração escrita pelo cliente como prova.
5. Reutilizar cache; não mostrar chaves em respostas/logs. Sem chave ou serviço disponível, retornar erro claro ao montar a programação.

**Aceite:** login válido/inválido, escrita sem sessão, logout, sessão expirada, canal duplicado, URLs válidas/inválidas, descrição em texto simples e metadados indisponíveis. Testar com provedor YouTube injetado, sem gastar cota real.

## Bloco 3 — Salvar e consultar grades diárias

**Ler:** módulos dos blocos 1/2. **Criar:** repositório/rotas e testes HTTP com relógio controlado.

1. Implementar criação manual, validação por durações verificadas, normalização e transação.
2. Implementar consulta por dia com fallback à última grade anterior. A consulta não cria cópias no banco nem depende de um cron.
3. Criar comando explícito de seed para os três canais atuais, preservando IDs. O seed não roda a cada inicialização nem sobrescreve grades. Uma grade demonstrativa usa metadados locais somente no seed, identificada como demonstração; o fluxo administrativo normal exige metadados verificados.

**Aceite:** 409 por data duplicada; uma falha não deixa itens parciais; dois dias diferentes; vários dias de fallback; grade futura ignorada; canal sem histórico; alteração posterior da duração de um vídeo não muda horários de grades salvas. Reabrir o banco e consultar novamente.

## Bloco 4 — Back office manual

**Ler:** contratos acima e cores/ícones existentes. **Criar:** `admin/` React/Vite, scripts de build e atendimento de `/admin/` no servidor.

Telas: login; lista/criação de canais; consulta de canal por data; criação de programação com URLs em lote. Usar botões Subir/Descer para ordenar, sem dependência de drag-and-drop. Mostrar título, duração, soma e horário previsto por item; informar a diferença para 24 h e como será preenchida/cortada.

Salvar deve enviar somente data e IDs ordenados. Botão Salvar fica desabilitado fora da tolerância ou durante consulta de vídeos. Após salvar, mostrar consulta somente leitura. Tratar 401, 409, erro do YouTube e canal sem grade. Não colocar botão de IA nesta etapa.

**Aceite:** fluxo completo no navegador com API/metadados controlados: login → canal → URLs → ordenar/remover → total válido → salvar → consultar; recarregar mantendo os dados no banco; sair bloqueia administração. Atualizar README com comandos reais.

## Bloco 5 — TV consumindo a programação do backend

**Ler:** `app/app.js`, `app/core.js`, `app/config.js`, `app/favorites.js` e `tests/browser.py`. **Criar:** adaptador de programação; alterar o mínimo da inicialização e resolução do app.

1. Buscar canais antes de inicializar favoritos e sintonizar. Tratar lista vazia com mensagem útil; não acessar `channels[0]` sem validar.
2. Resolver o item pelo horário do servidor (`serverNow` + tempo decorrido no cliente), offsets e limites da grade. Não continuar usando módulo da playlist Unix para grades diárias.
3. Exibir horas em Brasília mesmo se o dispositivo estiver em outro fuso. Janela da timeline que cruza meia-noite carrega ambos os dias.
4. Buscar grade ao trocar canal e antecipar/atualizar a data na virada. Sem requisição a cada segundo; uma atualização leve periódica (ex.: 60 s), na volta da visibilidade e na virada é suficiente para detectar uma grade recém-criada para hoje.
5. À meia-noite, iniciar o primeiro vídeo do novo dia no ponto correto, cortando o anterior. No evento ENDED, não carregar às cegas o próximo item de uma playlist circular; respeitar a grade diária, inclusive repetições de fechamento. Não interpretar o corte do app como remoção de anúncios do YouTube.
6. Ajustar o resolvedor e o manipulador de ENDED no app, sem reescrever `app/player.js`. Preservar áudio, favoritos locais, Info e modo só vídeo. Backend indisponível mostra erro/retry, sem inventar silenciosamente uma grade de demonstração.

**Aceite:** relógio/fuso controlados, sintonizar no meio de um item, repetição do último, corte à meia-noite, dia sem grade, grade criada para hoje e favoritos por IDs estáveis. Atualizar fixtures de rede nos testes da TV; não apagar verificações para fazê-los passar. Rodar `npm test` e, após a integração pronta, `npm run test:browser`.

## Bloco 6 — Entrega e regressão final

**Ler:** README e `scripts/build.cjs`. Não reestruturar a aplicação.

- Validar build do admin, início local, sessões, persistência após reiniciar o servidor e fluxo manual completo.
- Regressão de TV: controle remoto, quatro fontes, tema, painel sem rolagem, favoritos, metadados e autoplay conforme política do navegador.
- Atualizar versão e comandos documentados; preservar geração do IPK. O IPK abre a TV, não o back office.
- Se atualizar o ZIP, incluir admin, fontes, instruções e IPK atual. Excluir `.env`, dados SQLite/WAL/SHM, perfis de navegador, `node_modules/` e resultados de testes.
- Distinguir testes simulados, chamadas reais e validação física da LG. Registrar qualquer limitação sem afirmar que um teste com mock valida o hardware.

## Progresso

- [x] Bloco 1 — banco e regras
- [x] Bloco 2 — login, canais e URLs
- [x] Bloco 3 — grades e fallback
- [x] Bloco 4 — back office
- [x] Bloco 5 — integração da TV
- [x] Bloco 6 — entrega
