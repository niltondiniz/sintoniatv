# Sintonia TV

Deploy automático da `main` para a VPS: [guia de configuração do CI/CD](deploy/README.md).

O roteiro para implementar o backend manual e o back office está em [PLANO_BACKEND_ETAPA_1.md](PLANO_BACKEND_ETAPA_1.md), dividido em seis blocos para execução individual pelo Luna.

Protótipo de TV linear pessoal, com player oficial do YouTube, direcionado a LG webOS 25. A interface é original e usa canais de demonstração com filmes Blender; não reutiliza a grade do TuneGrid.

A interface ocupa toda a área do app. O modo **só vídeo** expande o mesmo iframe para toda a área da TV, sem recriar ou recarregar o player e sem depender da Fullscreen API do navegador.

## Testar pela rede interna

Não precisa de domínio nem de hospedagem pública. O computador serve a interface e consulta os detalhes dos vídeos por HTTP; a TV recebe o vídeo diretamente do YouTube pela internet. O computador deve permanecer ligado, com o servidor aberto.

1. Baixe e extraia o projeto no seu computador. Instale Node.js 24, se necessário.
2. Abra um terminal na pasta do projeto, instale as dependências e compile o painel administrativo:

   ```sh
   npm ci
   npm run build:admin
   ```
3. Inicie o servidor:

   ```sh
   npm start
   ```

4. O terminal mostra o endereço do computador na rede. Use na TV o endereço `http://IP-DO-COMPUTADOR:3000/`. `localhost` na TV apontaria para a própria TV.
5. Primeiro abra esse endereço no navegador da TV para verificar interface e acesso ao YouTube. O teste pelo navegador não comprova o comportamento das teclas de um app instalado.
6. Para testar como app instalado, instale `dist/com.sintonia.tv_0.6.0_all.ipk` usando Developer Mode. O IPK abre o app da TV e sua tela de configuração; informe o mesmo endereço e selecione **Abrir programação**. O painel administrativo continua em `/admin/` no navegador do computador.

Computador e TV devem estar na mesma rede, com comunicação entre dispositivos permitida. Uma rede de convidados pode isolar os aparelhos. Se necessário, permita somente a porta TCP 3000 no firewall do computador para a rede privada. Não é preciso abrir porta no roteador nem desativar o firewall. A TV precisa ter acesso à internet para o YouTube.

Para usar outra porta: defina `TV_PORT` antes de iniciar o servidor.

## Back office local

O painel administrativo usa o mesmo servidor e banco SQLite da TV. Compile os arquivos do painel antes do primeiro uso:

```sh
npm ci
npm run build:admin
npm start
```

Abra `http://localhost:3000/admin/` no navegador e entre com o login local de desenvolvimento `admin` / `admin`. O endereço da TV continua em `/`. Para criar canais e montar grades, o servidor precisa consultar os metadados do YouTube. Copie `.env.example` para `.env` e preencha `YOUTUBE_API_KEY`; a chave fica no servidor e não é enviada ao navegador.

### Busca de programação no YouTube

A geração é iniciada manualmente na tela de criação de programação e usa somente a YouTube Data API. Configure `YOUTUBE_API_KEY` no `.env` e reinicie o servidor; nenhuma chave ou chamada OpenAI é necessária.

O texto do prompt vira a consulta `q` do YouTube. A busca é paginada até `AI_MAX_SEARCH_REQUESTS` (8) e `AI_MAX_CANDIDATES` (400). `AI_JOB_TIMEOUT_SECONDS` (180) limita a execução total. O servidor confere os metadados antes de aceitar cada vídeo e usa seleção determinística em Node para montar uma lista-base de até 24h10. A grade salva repete a lista inteira, na mesma ordem, até fechar exatamente 24 horas; a última exibição pode ser cortada na virada do dia. Assim, uma lista manual ou gerada com apenas 20 minutos pode preencher o dia sem cadastrar o mesmo vídeo novamente. Cada item da prévia inclui link, título, autor e duração. Uma geração executa por vez; não há execução agendada.

A busca aceita vídeos entre 10 minutos e 3 horas; se o prompt pedir uma faixa mais estreita, ela é aplicada dentro desses limites. Só entram vídeos públicos e marcados pelo YouTube como incorporáveis, além da disponibilidade no Brasil. A duração é conferida pelos metadados, não apenas pela faixa aproximada usada na pesquisa. O seletor **Idioma do vídeo** permite escolher português, inglês, espanhol, francês, alemão, italiano, japonês, coreano ou chinês. Com um idioma escolhido, a busca exige o metadado `defaultAudioLanguage` correspondente; vídeos sem essa informação são descartados. A busca por idioma e o metadado não analisam o conteúdo integral do vídeo.

O painel também permite limitar a busca a um canal do YouTube (ID `UC…`, URL `/channel/UC…` ou `@identificador`), escolher um período de publicação em datas de Brasília, ordenar por relevância, data, visualizações, avaliação ou título, exigir legendas e selecionar somente HD. Com um canal informado, o texto da busca pode ficar vazio. O servidor resolve `@identificador` pela API `channels.list`, envia os filtros a `search.list` e confirma canal, datas, legendas e definição nos metadados de `videos.list` antes de montar a grade. Legendas podem existir em um idioma diferente do áudio escolhido e a disponibilidade no player da TV ainda depende do YouTube.

A YouTube Data API não expõe um campo confiável para identificar conteúdo exclusivo para membros. Por isso, o filtro público/incorporável não garante que todos esses vídeos sejam excluídos. A marca de vídeo incorporável também não garante reprodução em todos os casos: políticas da plataforma e reclamações de terceiros ainda podem bloquear o iframe. A prévia precisa ser revisada antes de salvar.

Para validar uma integração real, use um canal e uma data sem programação salva, informe um prompt, aguarde a prévia, revise/remova/reordene os vídeos e salve. Consulte a grade salva novamente e reinicie `npm start`; após entrar outra vez no painel, confirme que a programação continua disponível. A busca usa cota da YouTube Data API. Os testes automatizados usam respostas simuladas e não fazem chamadas reais.

O `.env` e o banco local em `data/` são ignorados pelo Git e não fazem parte dos pacotes de distribuição. O pacote webOS contém somente o app da TV; o back office e a geração por IA rodam no servidor do computador.

Para criar os três canais de demonstração e uma grade identificada como demonstração para a data de hoje em Brasília (sem consultar o YouTube):

```sh
npm run seed
```

Para escolher outra data, passe `--date=AAAA-MM-DD`. O seed não roda junto com o servidor e preserva canais e grades que já existam.

## Instalar na LG webOS

Na TV, instale o app **Developer Mode** da LG Apps, entre com sua conta LG Developer, habilite **Dev Mode Status** e **Key Server**. Siga a [documentação oficial da LG](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app) para registrar a TV no computador.

Com as dependências instaladas:

```sh
npm ci
npx ares-setup-device
npx ares-novacom --device minha-tv --getkey
npx ares-install --device minha-tv dist/com.sintonia.tv_0.6.0_all.ipk
npx ares-launch --device minha-tv com.sintonia.tv
```

No cadastro do dispositivo, use o IP da TV, porta `9922`, usuário `prisoner` e nome `minha-tv`. A passphrase para obter a chave é exibida pelo Developer Mode; digite-a somente no seu terminal. O modo de desenvolvimento da LG tem uma sessão com prazo; os apps de teste são removidos se esse modo for desativado.

Sem `--url`, o launcher da TV guarda o último endereço informado. Ao abrir, verifica `/api/health` e vai direto à programação se o servidor responder; se estiver indisponível, permite corrigir o endereço. Com `--url`, o pacote abre o endereço fixo configurado no build.

### Atualizar o ícone do app instalado

Os ícones usados pelo pacote webOS são `assets/icon.png` e `assets/large-icon.png`. Atualize esses arquivos no projeto, gere um novo pacote e instale-o na TV:

```sh
npm run build
npm run package:tv
npx ares-install --device minha-tv dist/com.sintonia.tv_0.6.0_all.ipk
```

Troque `minha-tv` pelo nome cadastrado no `ares-setup-device`. O build copia os dois arquivos de `assets/` para o pacote. Se a TV continuar exibindo o ícone anterior, feche e abra o app; o launcher pode manter a imagem em cache por algum tempo.

Para eliminar a tela de configuração do servidor e abrir um endereço fixo diretamente:

```sh
npm run build -- --url http://IP-DO-COMPUTADOR:3000/
npm run package:tv
```

Substitua o endereço pelo IP real informado por `npm start`. Para voltar ao pacote configurável, execute `npm run build` sem `--url` e empacote novamente. Em produção, use um endereço HTTPS estável.

## Comportamento e controle

| Ação | Comportamento |
| --- | --- |
| Abrir a programação | Exibe vídeo, informações e grade, ocupando a tela do app |
| Sem interação durante reprodução | Entra em só vídeo após 20 s, por padrão |
| Tela cheia | Entra em só vídeo imediatamente |
| Voltar / OK / setas em só vídeo | Retorna à grade; a primeira seta só revela a interface |
| Voltar na grade | Abre a confirmação para sair do app |
| Setas na grade | Move o foco entre controles e canais |
| OK | Aciona o controle focado |
| CH+ / CH− | Troca canal, inclusive em só vídeo |
| Botão `123` no painel | Abre teclado numérico na tela para sintonizar pelo número do canal |
| Dígitos enviados pelo controle/teclado | Sintoniza o canal correspondente após uma breve pausa; Enter confirma imediatamente |
| F no teclado de teste | Alterna grade e só vídeo |
| Azul | Alterna grade e só vídeo |
| Amarelo | Marca/desmarca o canal atual como favorito |
| Vermelho | Volta ao ponto ao vivo |
| Verde / Info / I | Abre as informações do vídeo |
| Botão CC na tela / C no teclado conectado | Ativa/desativa legendas do YouTube |
| Info ao sintonizar | Mostra temporariamente número e nome do canal no canto inferior esquerdo do vídeo |
| Movimento do Magic Remote | Reinicia a inatividade na grade; não sai sozinho de só vídeo |
| Configurações | Tema claro/escuro, fontes Pequena/Padrão/Grande/Extra grande e tempo de inatividade |
| Ícone de informações / Info / I | Abre título, canal do YouTube, descrição, data, visualizações e duração |
| Ícone de volume / M | Silencia ou restaura o áudio do vídeo |
| Barra de volume | Setas esquerda/direita ajustam de 5 em 5; OK alterna mute; cima/baixo muda o foco |
| Ícone de lua/sol no topo | Alterna tema claro/escuro |

Os códigos das teclas coloridas do Magic Remote são tratados pelo app. O controle pode não enviar números para aplicativos webOS; por isso há um teclado numérico na tela acessível pelo botão `123`. Dígitos são aceitos quando o aparelho ou um teclado conectado os envia. A tecla AD/SAP pode ser interceptada pela TV; use o botão CC na tela ou a tecla C de um teclado conectado.

A pausa, o carregamento, a perda de conexão, o app oculto e os diálogos impedem a entrada automática em só vídeo. Canal, categoria, favoritos, filtro de favoritos, tema, tamanho da fonte, legendas, nível de volume, último volume audível e tempo escolhido são salvos no localStorage do navegador, quando disponível. O mute vale durante a sessão; a cada abertura, o app prioriza som ligado. As escolhas são aplicadas automaticamente ao reabrir o app no mesmo endereço (protocolo, IP/domínio e porta); navegação privada ou limpar os dados do site pode remover essas preferências. Ao ocultar o app, a reprodução é pausada.

## Canais e programação

Cadastre canais e grades pelo painel administrativo em `/admin/`. A TV carrega os canais e a grade diária do servidor; para cada data, o servidor usa a grade salva mais recente daquela data ou de uma data anterior. Se não houver histórico, o canal fica fora do ar até existir programação. A resolução usa o relógio do servidor e exibe os horários em `America/Sao_Paulo`, mesmo se a TV estiver configurada em outro fuso. Favoritos continuam locais no aparelho.

Os IDs e as durações de demonstração precisam ser confirmados na TV, pois vídeos podem ser removidos ou ter a incorporação bloqueada pelo autor. Os canais são apenas exemplos. Conteúdo: [Big Buck Bunny](https://peach.blender.org/) e [Sintel](https://durian.blender.org/), Blender Foundation. O app incorpora os vídeos; não redistribui arquivos audiovisuais.

Ao selecionar um bloco futuro ou passado na grade, o app sintoniza o canal **no horário atual**. Não há reprodução sob demanda. Ao pausar e retomar, a reprodução pode ficar fora do ponto ao vivo; o botão **Ao vivo** volta ao ponto previsto.

## Ícones, grade compacta e áudio

A versão 0.6.0 usa SVGs locais do [Google Material Icons](https://github.com/google/material-design-icons), com licença Apache-2.0 incluída em `app/icons-LICENSE.txt`. Não precisa baixar fontes externas para desenhar os ícones. Os botões de ícone têm nome acessível e dica de ação.

As linhas do guia passaram de 4 para 2,65 em, mantendo altura mínima de 40 px e escala conforme a fonte escolhida. Exibem número/nome do canal, título e horário em uma apresentação compacta; detalhes completos continuam no modal. As linhas não reservam espaço para descrições ausentes. Quando há descrição do vídeo, um trecho em texto simples aparece abaixo do título na mesma altura de linha, cortado com reticências no espaço disponível.

O atalho Info está configurado em `infoKeyCodes: [457]` e `infoKeys: ['Info', 'i', 'I']`, em `app/config.js`. O código 457 é uma tentativa de compatibilidade com controles que o enviam; a lista atual de teclas do Magic Remote não garante Info. É preciso validar no seu controle. Se Info não for repassado ao app, use o ícone na tela e configure outra tecla disponível. Info/I fecha o modal quando pressionado novamente. O botão Voltar também fecha, restaurando o modo de visualização anterior.

Mute e barra de volume controlam **o áudio do player YouTube**, usando `mute`, `unMute`, `setVolume`, `getVolume` e `isMuted` da API oficial. O volume geral da TV continua sendo controlado pelo sistema. As teclas físicas de volume não são interceptadas. O atalho de teclado M alterna mute.

O nível e o último volume audível são preservados ao trocar canal, alternar só vídeo e reabrir o app. O mute é preservado nas trocas de canal durante a sessão, mas não é reaplicado ao abrir o app: a abertura sempre tenta reproduzir com som. Ao tirar mute, o nível anterior é restaurado; se o nível foi zerado durante a sessão, o último nível audível é recuperado. A interface também acompanha mudanças de volume feitas nos controles nativos do YouTube a cada segundo.

## Favoritos e descrições na timeline

Use a estrela no painel atual ou ao lado de cada canal para marcar/desmarcar um favorito. A estrela é uma ação separada de sintonizar; marcar outro canal não muda a reprodução. O filtro **Favoritos** combina com a categoria selecionada. Se não houver favoritos, o app mostra uma orientação em vez de interromper o vídeo atual. Remover um canal com foco no filtro de favoritos move o foco para outro canal visível ou para o próprio filtro.

Favoritos são IDs de canais armazenados em `sintonia.favorites` no localStorage; o estado do filtro usa `sintonia.favoritesOnly`. O contrato de armazenamento está isolado em `app/favorites.js` para permitir a substituição futura por uma API. Nesta versão, não há gravação de favoritos no servidor.

O resumo da timeline é um trecho da descrição do próprio vídeo: espaços/quebras de linha são normalizados e o texto é cortado visualmente com reticências. Não usa a descrição do canal como se fosse a descrição do vídeo. Com a API configurada, a prévia é carregada automaticamente. Se a API estiver indisponível, a grade mantém os dados salvos no backend e a timeline continua compacta.

## Play e som na abertura

Toda abertura configura `autoplay: 1`, `mute: 0`, restaura um volume positivo e chama `playVideo()` quando o player está pronto. O mute da sessão anterior não impede o som na abertura. Se o volume salvo era zero, recupera o último volume audível (ou o nível padrão de 100% caso ele não exista). O volume geral da TV e saídas de áudio continuam sob controle do webOS.

O app não pode impor autoplay com áudio quando o navegador/YouTube exige uma ação do usuário. Se ocorrer o evento oficial `onAutoplayBlocked`, mostra **Iniciar** (nome acessível **Iniciar vídeo com som**) e um clique/OK tenta iniciar com áudio. Não entra automaticamente em reprodução silenciada. Se a API ficar pronta sem emitir reprodução nem bloqueio, tenta `playVideo()` mais uma vez após 1,8 s; uma pausa explícita cancela essa tentativa. Não há repetição contínua nem retomada automática de uma pausa feita pelo usuário.

Referência: [evento onAutoplayBlocked da API IFrame](https://developers.google.com/youtube/iframe_api_reference#onAutoplayBlocked).

## Custo da chave do YouTube

Criar a chave e usar a YouTube Data API dentro da cota padrão é gratuito. Atualmente, a cota padrão compartilhada das consultas como `videos.list` é 10.000 unidades diárias por projeto. `videos.list` custa 1 unidade por chamada, e o servidor reutiliza cada resposta durante 15 minutos. Assistir pelo iframe não dispara essas consultas continuamente: o app consulta os vídeos presentes na janela da timeline e os detalhes abertos no modal, com deduplicação e cache.

Ao esgotar a cota, as consultas ficam indisponíveis até a renovação ou aprovação de uma extensão; não há compra automática de unidades pelo app. Outros serviços Google Cloud que você habilitar, como hospedagem paga, têm custos separados.

Referências: [cotas oficiais](https://developers.google.com/youtube/data/determine_quota_cost), [criação de credenciais](https://developers.google.com/youtube/data/getting-started) e [teclas do Magic Remote](https://webostv.developer.lge.com/develop/guides/magic-remote).

## Detalhes reais do YouTube

O ícone **Sobre este vídeo**, na linha de controles ao lado do player, abre um modal que preserva a reprodução. O atalho Info também funciona em só vídeo: ao fechar, o app retorna ao modo anterior sem recarregar o player. O modal suspende o timer de inatividade, permite rolar a descrição com as setas e devolve o foco ao botão ao fechar com Voltar.

O player incorporado não fornece descrição completa, data e visualizações. O servidor consulta a **YouTube Data API v3**, endpoint `videos.list`, com `snippet`, `statistics` e `contentDetails`.

1. No Google Cloud, habilite **YouTube Data API v3** e crie uma chave de API restrita a esse serviço.
2. Copie `.env.example` para `.env`, na raiz do projeto.
3. Preencha `YOUTUBE_API_KEY` somente no `.env` do seu computador e reinicie `npm start`. Não envie essa chave pelo chat nem coloque em `app/config.js`.

A chave não é enviada à TV. As consultas usam cache de 15 minutos no servidor e também são reutilizadas na timeline. O cliente busca no máximo quatro vídeos em paralelo e não repete a busca para cada aparição do mesmo vídeo na grade. Após uma falha na timeline, aguarda pelo menos 30 segundos antes de tentar novamente ao redesenhar a grade. A contagem pode estar até 15 minutos defasada. Ao hospedar fora do servidor Node incluído, disponibilize também a rota `/api/videos/:id` no mesmo domínio; só os arquivos estáticos não fornecem os metadados completos.

Sem chave, sem conexão, com vídeo removido ou quando a API não fornece um campo, o modal mostra os dados cadastrados e informa os campos indisponíveis. Não mostra visualizações ou datas fictícias. A duração retornada pela API é usada no modal quando disponível; a grade continua usando a duração cadastrada.

O indicador no painel distingue **AO VIVO**, **PAUSADO**, **FORA DO AO VIVO**, carregamento e indisponibilidade. “Ao vivo” se refere ao horário da grade linear: os filmes incorporados continuam sendo vídeos gravados.

O painel lateral cabe sem rolagem: informações e controles têm espaços reservados, com volume e troca de canal na mesma linha. O título usa até duas linhas; em telas de até 650 px de altura, usa uma linha e a chamada adicional do canal é omitida. O texto completo permanece no modal. Aumentar a fonte não empurra botões para fora do painel. Os modais seguem o tema e tamanho de fonte escolhidos; a descrição completa pode ser rolada dentro do modal.

Referência: [YouTube Data API — videos.list](https://developers.google.com/youtube/v3/docs/videos/list).

## YouTube, anúncios e limites

- Usa a API IFrame oficial, sem extração de URLs de mídia ou credenciais de API.
- Mantém controles e anúncios do YouTube acessíveis. Não sobrepõe botões próprios ao iframe nem remove anúncios.
- A grade usa tempo de relógio e durações cadastradas, sem acrescentar anúncios.
- Não há garantia de sincronização após anúncios: a API oficial não fornece um evento público específico de início/fim de publicidade. Uma estimativa pela duração evita usar um anúncio curto como duração do filme na barra de progresso; isso pode falhar.
- O modo só vídeo preserva a proporção do conteúdo no player; vídeos com outra proporção podem ter barras pretas.
- O YouTube pode bloquear autoplay com som ou a incorporação de um vídeo. O botão Iniciar e mensagens de erro tratam esses casos, sem contornar restrições.
- É necessário validar na TV o recebimento de teclas quando o iframe do YouTube ganha foco, incluindo após interação com anúncios. Eventos de um iframe de outra origem não podem ser capturados pelo documento pai. Não há uma camada invisível bloqueando o player para contornar isso.
- A execução em HTTP pela rede interna precisa ser validada no aparelho. Políticas futuras do YouTube ou do navegador podem exigir outro arranjo de hospedagem.

## Interface sem rolagem no painel

O painel ao lado do vídeo usa um layout em grade com orçamento vertical para todas as ações. A área de vídeo e a grade de canais continuam ocupando a tela. As configurações usam uma disposição de duas colunas para caber na janela. O guia pode navegar entre canais e a descrição extensa pode ser rolada no modal de informações; isso não provoca rolagem do painel principal.

## Desenvolvimento e verificação

```sh
npm ci
npm test
npm run build
npm run package:tv
```

Para os testes de navegador, instale Playwright para Python e Chromium. O padrão é `/usr/bin/chromium`; em outros sistemas, informe `CHROMIUM_PATH` ao executar `npm run test:browser`. Isso é necessário apenas para testes.

As validações automatizadas usam respostas simuladas para YouTube e para o player, exceto os testes de API que fornecem um cliente YouTube controlado. Elas cobrem relógio/grade, sessões, persistência SQLite, painel, controle remoto simulado, quatro tamanhos de fonte, tema, favoritos, metadados e política de autoplay. **Não comprovam chamadas reais ao YouTube, reprodução, anúncios, som ou compatibilidade física com a TV LG.** Faça a validação final em uma TV LG e registre separadamente o resultado. O IPK contém o launcher da TV, não o back office; o servidor e `/admin/` rodam no computador.

A tentativa de reprodução real neste ambiente falhou ao acessar `https://www.youtube.com/iframe_api`, com `net::ERR_TUNNEL_CONNECTION_FAILED`. O app exibiu a mensagem de erro e manteve a grade acessível. Esse resultado não determina o comportamento na sua rede interna.

O arquivo `test-results/guide-mocked-player.png`, quando gerado, mostra um player simulado e serve apenas para inspeção do layout. O código de execução não tem modo de player simulado.

Documentação de referência: [apps hospedados](https://webostv.developer.lge.com/develop/getting-started/web-app-types), [botão Voltar](https://webostv.developer.lge.com/develop/guides/back-button), [YouTube IFrame API](https://developers.google.com/youtube/iframe_api_reference).
