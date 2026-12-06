# SintoniaTV — Cinema & Guide

## 1. Objetivo

Redesenhar a interface do SintoniaTV com prioridade para televisão, mantendo uma experiência adaptada para computador, tablet e celular.

A nova interface deve:

- Dar protagonismo ao vídeo.
- Aproveitar a largura disponível, evitando grandes áreas vazias.
- Apresentar canais e programação com hierarquia clara.
- Ter acabamento tecnológico, com cores profundas e detalhes precisos.
- Ser legível à distância na TV.
- Funcionar com controle remoto, mouse, teclado e toque.
- Preservar a separação entre consultar um canal e sintonizá-lo.

As imagens são referências de direção visual. Não copiar literalmente suas proporções, textos, datas ou horários.

---

## 2. Preservação da implementação atual

Antes de alterar, ler as instruções do repositório e identificar:

- Inicialização e configuração do app.
- Player e integração com YouTube.
- Gerenciador de foco e atalhos.
- Resolvedor da programação.
- Estados de seleção e sintonia.
- Favoritos e preferências.
- Modais e configurações.
- Testes existentes.

Preservar:

- Backend e contratos da API.
- Regras de programação e retorno ao vivo.
- Player oficial do YouTube.
- Autoplay e tratamento do bloqueio do navegador.
- Favoritos existentes.
- Tema, fontes e preferências persistidas.
- Entrada automática em modo só vídeo.
- Instalação e empacotamento para webOS.

Não reescrever o backend nem trocar o framework para executar o redesign.

**Não criar um segundo player para outro breakpoint. O mesmo iframe deve permanecer montado.**

---

## 3. Identidade visual

### Direção

Interface cinematográfica, tecnológica e organizada.

A aparência deve vir de:

- Boa composição.
- Contraste entre superfícies.
- Tipografia consistente.
- Estados de foco bem definidos.
- Cores de identificação dos canais.
- Vídeo com proporção correta.

Evitar excesso de brilho, efeitos decorativos, transparências e bordas em todos os elementos.

### Cores iniciais

Implementar como tokens, com equivalentes para o tema claro.

| Token | Referência inicial |
|---|---|
| Fundo principal | `#080E1A` |
| Superfície | `#0D1726` |
| Superfície elevada | `#122137` |
| Borda discreta | `#24384E` |
| Texto principal | `#F3F6FB` |
| Texto secundário | `#A8B8CC` |
| Azul principal | `#2870FF` |
| Ciano de foco | `#35C8F5` |
| Favorito | `#F5C451` |
| Ao vivo | `#FF5264` |

As cores são ponto de partida. Ajustar pelo contraste real.

### Acabamento

- Cantos moderadamente arredondados.
- Bordas finas e discretas.
- Fundo com variação tonal sutil.
- Brilho localizado somente no foco.
- Divisórias menos contrastantes que o texto.
- Sem animações contínuas de luz.
- Sem aplicar `backdrop-filter` ou grandes desfoques como requisito visual.

Evitar cartões dentro de cartões sem necessidade.

---

## 4. Estrutura principal em telas largas

Usar três áreas funcionais:

```text
┌─────────────────────────────────────────────────────────────┐
│ Marca                                      Hora  Tema  ⚙   │
├──────────────┬──────────────────────────────┬─────────────────┤
│              │ Assistindo agora             │ Programação     │
│ Canais       │ Nome do canal                │ Canal consultado│
│              │                              │                 │
│ Lista        │ Vídeo 16:9                   │ Horários        │
│              │                              │ e programas     │
│              │ Título e progresso           │                 │
│              │ Próximo neste canal          │                 │
│ Atalhos      │                              │                 │
└──────────────┴──────────────────────────────┴─────────────────┘
```

### Proporções de referência

Em 1920 × 1080:

- Margens externas: aproximadamente 24–32 px.
- Espaço entre áreas: 16–24 px.
- Lista de canais: aproximadamente 250–290 px.
- Programação: aproximadamente 320–380 px.
- Área central: todo o espaço restante.

Não usar três colunas iguais.

As dimensões devem responder à largura, à altura disponível e à fonte escolhida.

### Orçamento vertical

A área central deve reservar espaço para:

1. Identificação do canal reproduzido.
2. Vídeo.
3. Título e progresso.
4. Próximo programa, quando couber.

O vídeo usa o maior tamanho possível dentro desse orçamento, preservando 16:9.

Não determinar sua largura sem considerar a altura restante.

Se faltar altura:

1. Reduzir espaços secundários.
2. Compactar a identificação.
3. Ocultar a seção “Em seguida”.
4. Reorganizar o layout.
5. Mostrar menos itens simultaneamente.

Não deformar o vídeo nem reduzir a fonte abaixo da preferência escolhida.

---

## 5. Cabeçalho

### Esquerda

- Marca `sintonia.`
- Identificação discreta `TV`.

A frase apresentada no conceito é opcional. Omitir quando reduzir espaço útil.

### Direita

- Horário.
- Alternância claro/escuro.
- Configurações.

### Comportamento

- Sol no tema escuro, oferecendo a mudança para claro.
- Lua no tema claro, oferecendo a mudança para escuro.
- Nomes acessíveis descrevendo a ação.
- Preferência persistida pelo mecanismo atual.
- Nenhuma mudança de tema recarrega o player.

Na TV, esses ícones não entram no percurso direcional principal. Permanecem disponíveis por ponteiro e pelo painel de configurações rápidas.

---

## 6. Lista de canais

### Cabeçalho

Mostrar:

- “Canais”.
- Categoria ou filtro atual em texto secundário.

No computador e nos dispositivos de toque, o filtro pode ser um controle direto. Na TV, deve ser acessível pelas configurações rápidas, sem acrescentar outro ponto de foco à tela principal.

### Linha do canal

Cada linha contém:

- Número.
- Faixa colorida abaixo do número.
- Nome.
- Categoria curta, quando houver espaço.
- Indicador de reprodução, se sintonizado.
- Estrela, se favorito.

A categoria deve usar os dados reais do canal. Não inventar uma descrição para preencher a interface.

### Hierarquia

- Nome: informação principal.
- Número: secundário, mas legível.
- Categoria: opcional e menos destacada.
- Cor: identificação complementar.

Evitar monogramas grandes e blocos coloridos competindo com o vídeo.

### Estados independentes

```js
focusedChannelId
playingChannelId
```

| Estado | Aparência |
|---|---|
| Consultado/selecionado | Fundo azul discreto e contorno ciano |
| Sintonizado | Pequeno indicador de reprodução |
| Favorito | Estrela dourada |
| Selecionado e sintonizado | Combinação dos estados |

Mostrar somente um foco direcional na tela principal.

### Rolagem

- A lista pode rolar internamente.
- O cabeçalho e a legenda dos atalhos permanecem visíveis.
- O canal selecionado deve permanecer dentro da área visível.
- Evitar saltos de rolagem ao atualizar favoritos ou dados.

---

## 7. Área de reprodução

### Identificação acima do vídeo

Mostrar:

```text
ASSISTINDO AGORA
Deep Idle Room                         ● AO VIVO
```

O texto auxiliar deve ser discreto. O nome do canal tem destaque moderado.

Preservar estados reais:

- Reproduzindo.
- Pausado.
- Carregando.
- Fora do ao vivo.
- Indisponível.

Não manter “AO VIVO” quando o estado não corresponder ao ponto atual da grade.

### Vídeo

- Proporção 16:9.
- Sem deformação.
- Sem recorte artificial.
- Barras permitidas quando necessárias ao conteúdo.
- Cantos discretamente arredondados.
- Mesmo iframe em todos os layouts e modos.

Não adicionar elementos próprios sobre o iframe para esconder controles, publicidade ou bloquear interações.

### Informações abaixo

- Título do vídeo.
- Autor, quando acrescentar informação.
- Progresso.
- Horário inicial/final.
- Tempo restante.

Título:

- Destaque menor que o vídeo.
- Até duas linhas em telas grandes.
- Uma linha em layouts compactos.
- Reticências quando necessário.
- Conteúdo completo no modal Info.

Não reduzir automaticamente a fonte de títulos longos.

### Em seguida neste canal

Se houver espaço, mostrar uma faixa compacta:

```text
EM SEGUIDA NESTE CANAL
Hyperfocus Performance                       10:53
```

Essa faixa pertence ao **canal reproduzido**.

Ocultá-la em telas baixas antes de sacrificar o vídeo ou a legibilidade.

---

## 8. Painel de programação

Em telas largas, a programação ocupa a coluna direita.

### Cabeçalho

```text
Programação
Bossa Nova
Hoje · 6 dez
```

O nome deve corresponder ao **canal selecionado**, mesmo que outro esteja tocando.

### Itens

Cada programa mostra:

- Horário inicial.
- Título.
- Duração.
- Indicador “AGORA”, quando aplicável.

Apresentar uma linha vertical discreta conectando os horários.

Essa linha é um recurso de organização. **Não representa uma escala proporcional à duração.**

### Densidade

- Preferir seis a oito programas visíveis quando houver espaço.
- Mostrar menos itens nas fontes maiores.
- Títulos com até duas linhas em telas grandes.
- Sem descrições completas.
- Sem botões por programa.
- Sem foco direcional nos itens na TV.

### Navegação temporal

Na TV:

- Esquerda/direita mudam a página de programação.
- O foco permanece no canal.
- Trocar o canal selecionado retorna à página que contém o horário atual.

No computador e no toque:

- Disponibilizar navegação temporal explícita.
- Não permitir que um gesto horizontal no EPG seja interpretado como avanço do vídeo.

### Integridade

- Mostrar horários e durações reais.
- Identificar a data ao atravessar a meia-noite.
- Respeitar fallback e canal sem programação.
- Não cadastrar conteúdos ilustrativos das imagens.

---

## 9. Regras de seleção e sintonia

### Selecionar

Atualiza:

- Foco.
- Canal consultado.
- Programação exibida.

Não altera:

- Vídeo.
- Áudio.
- Progresso.
- Canal persistido como último assistido.

### Sintonizar

Atualiza:

- Canal reproduzido.
- Vídeo e posição na grade.
- Metadados de reprodução.
- Último canal assistido.

### Exemplo

```text
Reproduzindo: Deep Idle Room
Selecionado: Bossa Nova

Vídeo e progresso: Deep Idle Room
Programação lateral: Bossa Nova
Amarelo curto: favorita Bossa Nova
Amarelo longo: alterna CC do vídeo de Deep Idle Room
OK: sintoniza Bossa Nova
```

Não misturar os dois estados nas atualizações assíncronas.

---

## 10. Experiência na TV

### Ocupação da tela

- Aplicação ocupa toda a área disponível.
- Sem largura máxima de site centralizado.
- Sem rolagem vertical da página.
- Listas podem ter rolagem interna.
- Modo só vídeo continua ocupando toda a tela.

### Foco

Somente canais recebem foco direcional na tela principal.

Exceções:

- Modais.
- Configurações rápidas.
- Confirmação de saída.

Essas interfaces possuem navegação local e restauram a seleção ao fechar.

### Controle remoto

| Entrada | Ação |
|---|---|
| Cima/baixo | Selecionar canal |
| Esquerda/direita | Paginar EPG |
| OK | Sintonizar canal selecionado |
| OK no canal reproduzido | Alternar play/pausa |
| Amarelo curto | Favoritar canal selecionado |
| Amarelo longo | Alternar legendas do vídeo reproduzido |
| Verde curto | Info do vídeo reproduzido |
| Verde longo | Configurações rápidas |
| Azul | Alternar modo só vídeo |
| Vermelho | Retornar ao vivo do canal reproduzido |
| Números | Selecionar canal; OK confirma |
| Play/Pause físico | Controlar reprodução |
| Mute/volume físicos | Funções do sistema |

Preservar os mapeamentos configuráveis e validar as teclas recebidas no hardware.

### Pressionamentos longos

Usar inicialmente 800 ms, configuráveis.

- Não executar a ação curta ao iniciar.
- Ação curta ocorre ao soltar antes do limiar.
- Ação longa ocorre uma vez ao atingir o limiar.
- Soltar após ação longa não dispara ação curta.
- Repetição de `keydown` não reinicia o temporizador.
- Limpar temporizadores ao perder foco ou ocultar o app.

### Legenda

Na TV, manter somente:

```text
● Favoritar    ● Info    ● Tela cheia    ● Ao vivo
```

Sem instruções permanentes de OK, setas, números, pausa ou mute.

---

## 11. Experiência no computador

Preservar a identidade visual, adaptando interação e densidade.

### Layout

- Três colunas quando houver largura e altura suficientes.
- Duas áreas quando a janela não comportar o painel lateral.
- Programação abaixo do vídeo no layout intermediário.
- Não manter espaços vazios apenas para conservar o número de colunas.

### Interações

- Clique na linha seleciona e consulta o canal.
- Enter confirma a sintonia.
- Uma ação “Assistir”, disponível no canal selecionado, permite confirmar com mouse.
- Não exigir duplo clique como única alternativa.
- Estrelas e filtros podem ser controles diretos.
- Todos os controles diretos devem ser acessíveis por teclado.

### Reprodução

Mostrar controles compactos fora do iframe para:

- Play/pausa.
- Mute.
- CC.
- Info.
- Modo só vídeo.

Não precisam aparecer permanentemente com o mesmo destaque da TV.

Atalhos de teclado não devem agir enquanto o usuário digita em campos de configurações ou pesquisa.

---

## 12. Experiência no tablet

### Paisagem

Preferir:

- Lista de canais à esquerda.
- Vídeo à direita.
- Informações abaixo.
- Programação abaixo do vídeo.

Não comprimir três colunas apenas porque a orientação é paisagem.

### Retrato

- Vídeo acima.
- Informações compactas.
- Alternância entre Canais e Programação abaixo.

### Toque

- Áreas de interação com pelo menos 44 × 44 CSS px.
- Sem funcionalidades disponíveis somente por hover.
- Selecionar canal consulta a programação.
- Ação explícita “Assistir” confirma a troca.
- Favoritar e CC devem ter ações diretas; não exigir os atalhos coloridos.

A legenda de controle remoto não aparece nesse contexto.

---

## 13. Experiência no celular

### Estrutura

```text
Cabeçalho compacto
Vídeo 16:9
Identificação e progresso
Controles por toque
Abas: Canais | Programação
Conteúdo da aba
```

### Regras

- Uma coluna.
- Rolagem vertical natural.
- Sem tabela de três colunas reduzida.
- Sem textos microscópicos.
- Sem rolagem horizontal da página.

### Vídeo

Manter no topo durante a consulta, desde que não ocupe praticamente toda a altura útil.

Em telas baixas ou paisagem, permitir modo de reprodução mais compacto ou modo só vídeo.

Não prender simultaneamente cabeçalho, vídeo, metadados e controles se isso deixar a lista sem espaço.

### Abas

**Canais:**

- Número, cor e nome.
- Indicadores de favorito e reprodução.
- Ação de assistir no canal selecionado.

**Programação:**

- Programação do canal consultado.
- Horário, título e duração.
- Identificação clara do canal.

Trocar abas não altera a sintonia nem recria o player.

---

## 14. Responsividade

Separar três decisões:

1. Ambiente de TV ou navegador comum.
2. Largura e altura disponíveis.
3. Entrada predominante: controle, ponteiro ou toque.

Não usar somente a largura para concluir que o dispositivo é uma TV.

### Faixas iniciais

| Condição | Layout preferencial |
|---|---|
| Tela larga com altura suficiente | Três colunas |
| Janela intermediária ou tablet paisagem | Canais + reprodução, EPG abaixo |
| Tela estreita ou tablet retrato | Reprodução acima, navegação abaixo |
| Celular | Uma coluna com abas |

Referências iniciais para avaliar:

- Amplo: aproximadamente 1440 px ou mais.
- Intermediário: aproximadamente 900–1439 px.
- Compacto: abaixo de aproximadamente 900 px.

Os limites devem ser ajustados após medir o conteúdo real.

A altura também precisa participar da decisão. Uma janela de 1920 × 700 não deve receber automaticamente a mesma composição de 1920 × 1080.

### Configuração de fonte

Manter os quatro tamanhos existentes.

Ao aumentar a fonte:

- Reduzir itens simultaneamente visíveis.
- Permitir mais espaço por linha.
- Compactar ou ocultar informações secundárias.
- Preservar navegação e ações essenciais.

Não reduzir silenciosamente a fonte para fazer caber.

---

## 15. Tipografia

Referência para TV Full HD na fonte padrão:

| Elemento | Referência |
|---|---|
| Nome do canal reproduzido | 22–28 px |
| Título do vídeo | 22–26 px |
| Nome na lista | 18–22 px |
| Título dos programas | 18–20 px |
| Metadados | 16–18 px |
| Textos auxiliares | Menor destaque, mantendo legibilidade |

No computador, usar densidade um pouco maior. No celular, priorizar leitura e toque.

Esses valores são referências, não tamanhos rígidos para todos os dispositivos.

Usar poucos pesos. Não colocar toda a interface em negrito.

---

## 16. Tema claro

O tema claro deve manter a mesma identidade:

- Fundo cinza muito claro.
- Superfícies brancas.
- Texto azul-escuro.
- Bordas suaves.
- Azul/ciano para estados.
- Contraste suficiente em horários e textos secundários.

Não aplicar simples inversão de cores.

Validar favoritos, foco, programa atual e mensagens nos dois temas.

---

## 17. Estados e mensagens

Prever visualmente:

- Carregamento inicial.
- Lista vazia.
- Filtro sem resultados.
- Canal sem histórico de programação.
- EPG carregando.
- EPG indisponível.
- Vídeo indisponível.
- Autoplay bloqueado.
- Pausa.
- Fora do ponto ao vivo.
- Favorito adicionado/removido.
- Legendas indisponíveis.
- Número de canal inexistente.

Regras:

- Mensagens curtas.
- Sem detalhes técnicos no fluxo normal.
- Falha no EPG não interrompe o vídeo.
- Notificações não deslocam o layout.
- Não roubar o foco para mostrar confirmação.
- Não apresentar erro antigo de um canal anteriormente selecionado.

Quando o navegador exigir interação para iniciar com som, preservar a ação de início já existente.

---

## 18. Carregamento e desempenho

- Cachear EPG pelo canal e data.
- Aplicar debounce curto à seleção rápida.
- Cancelar ou desconsiderar respostas obsoletas.
- Não buscar novamente a mesma programação a cada renderização.
- Não atualizar o player quando apenas o foco muda.
- Não reconstruir o iframe ao mudar tema, fonte ou layout.
- Não usar animações pesadas no fundo.
- Evitar listas e componentes duplicados para cada breakpoint.
- Preservar seleção e sintonia ao redimensionar a janela.

Preferir reorganização por CSS Grid/Flex e componentes compartilhados.

Ajustes de layout não devem criar solicitações extras de reprodução.

---

## 19. Movimento e foco

- Transições curtas, aproximadamente 120–180 ms.
- Foco com borda e fundo, sem depender somente de brilho.
- Evitar zoom que faça as linhas colidirem.
- Sem animação contínua decorativa.
- Respeitar preferência de movimento reduzido.
- Hover não substitui foco.
- Mudança de seleção não deve produzir deslocamento de toda a página.

---

## 20. Sequência de implementação

### Bloco 1 — Estrutura e tokens

- Inspecionar a implementação.
- Criar tokens de tema e espaçamento.
- Implementar a estrutura ampla.
- Preservar o player e os estados existentes.

### Bloco 2 — Canais e programação

- Refinar linhas e indicadores.
- Separar visualmente seleção e sintonia.
- Implementar painel vertical.
- Preservar paginação, cache e atualização assíncrona.

### Bloco 3 — Reprodução e informações

- Dimensionar o vídeo pelo espaço disponível.
- Implementar identificação, progresso e próximo programa.
- Validar modo só vídeo e continuidade do iframe.

### Bloco 4 — Adaptações responsivas

- Computador.
- Tablet paisagem e retrato.
- Celular.
- Controles apropriados a cada entrada.

### Bloco 5 — Regressão e acabamento

- Temas.
- Fontes.
- Foco e atalhos.
- Estados de erro e carregamento.
- Capturas comparativas.

Não considerar concluído apenas porque a resolução usada durante o desenvolvimento ficou boa.

---

## 21. Matriz mínima de validação

| Contexto | Resolução de referência |
|---|---|
| TV Full HD | 1920 × 1080 |
| TV com viewport menor | 1280 × 720 |
| Monitor do Mac, janela larga | 1920 × 868 |
| Notebook | 1440 × 900 |
| Janela larga e baixa | 1920 × 700 |
| Tablet paisagem | 1180 × 820 |
| Tablet retrato | 820 × 1180 |
| Celular | 390 × 844 |
| Celular compacto | 360 × 740 |

Validar os quatro tamanhos de fonte principalmente na TV e nas transições de layout.

Testes em navegador com eventos simulados não comprovam a entrega das teclas físicas da LG.

---

## 22. Checklist final

- [ ] Layout amplo usa três áreas com proporções equilibradas.
- [ ] Espaço lateral anteriormente vazio passou a ter função.
- [ ] Vídeo preserva 16:9 e continua protagonista.
- [ ] Títulos longos não deformam o layout.
- [ ] Seleção e sintonia permanecem independentes.
- [ ] EPG acompanha o canal consultado.
- [ ] Informações centrais acompanham o canal reproduzido.
- [ ] Favoritos existentes preservados.
- [ ] Amarelo curto e longo funcionam sem conflito.
- [ ] Atalhos da TV preservados.
- [ ] TV ocupa toda a tela, sem rolagem da página.
- [ ] Modo só vídeo preserva o mesmo iframe.
- [ ] Computador possui confirmação de sintonia por mouse e teclado.
- [ ] Tablet tem áreas de toque confortáveis.
- [ ] Celular usa uma coluna e abas legíveis.
- [ ] Nenhuma funcionalidade essencial depende de hover.
- [ ] Tema claro e escuro completos.
- [ ] Quatro fontes suportadas.
- [ ] Redimensionamento não interrompe reprodução.
- [ ] Estados vazios, erros e autoplay tratados.
- [ ] Capturas finais entregues na matriz de resoluções.
- [ ] Limitações dependentes da LG registradas.

**Instrução para o agente:** implementar sobre a versão atual, usando as imagens como referência visual e esta especificação como referência de comportamento. Quando houver conflito entre a imagem e uma regra funcional, preservar a regra funcional. Não substituir dados reais pelos exemplos do conceito.