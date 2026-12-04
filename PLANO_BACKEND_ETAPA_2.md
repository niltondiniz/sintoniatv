Segue o conteúdo para salvar como **`PLANO_BACKEND_ETAPA_2_IA.md`** na raiz do projeto e entregar ao Luna.

---

# Etapa 2 — Geração de programação com IA

Implementar a geração de grades diárias por prompt no back office existente. Reaproveitar autenticação, canais, metadados, montagem manual, persistência, normalização e reprodução implementados na etapa 1.

> **Decisão atualizada:** a geração usa a YouTube Data API diretamente, sem chamadas à OpenAI. O texto do prompt vira uma consulta `q`; o Node filtra os metadados retornados e monta a grade de 24 horas. As seções abaixo que descrevem interpretação ou avaliação OpenAI são o desenho original e estão substituídas por essa implementação. A busca do YouTube não garante interpretação semântica perfeita do prompt.

Executar **um bloco por vez**, atualizando o checklist ao concluir. Não iniciar o bloco seguinte no mesmo turno.

## 1. Decisões e escopo

- A geração será iniciada manualmente no painel administrativo.
- Cada geração pertence a um canal e uma data.
- O usuário informa as características do conteúdo em um prompt.
- A programação sempre corresponde ao dia completo em `America/Sao_Paulo`.
- O usuário pode conferir, remover e reordenar os vídeos antes de salvar.
- Gerar uma sugestão não salva nem publica uma programação.
- Depois de salva, a grade permanece somente para consulta, conforme a etapa 1.
- Preservar o fallback que reutiliza a última programação anterior.
- Persistir o prompt utilizado para rastreabilidade e evolução futura.
- Não implementar geração diária automática, cron, prompts recorrentes ou criação automática de canais.
- Não alterar a implementação do player nem o tratamento de anúncios.

**Exemplo de prompt:**

> Inglês nível B1, com foco em listening e conversação. Priorize vídeos entre 30 minutos e 3 horas, com áudio em inglês. Evite aulas focadas em gramática. Não repita vídeos dentro do dia.

## 2. Verificação inicial obrigatória

Antes de implementar:

- Ler as instruções `AGENTS.md` aplicáveis.
- Inspecionar o backend realmente implementado na etapa 1.
- Identificar autenticação, migrações, serviço YouTube, normalizador, repositório de grades e montador administrativo.
- Executar as verificações básicas existentes e registrar falhas anteriores.
- Adaptar os nomes e caminhos sugeridos neste documento à organização atual.

**Não reconstruir a etapa 1 a partir do seu planejamento. A implementação aprovada é a referência.**

## 3. Arquitetura

Separar responsabilidades em módulos pequenos, seguindo os padrões atuais do projeto.

| Componente | Responsabilidade |
|---|---|
| Interpretador OpenAI | Converter o prompt em consultas e restrições estruturadas |
| Busca YouTube | Encontrar IDs reais e consultar seus metadados |
| Avaliador OpenAI | Avaliar relevância e sugerir ordenação dos candidatos |
| Seletor de programação | Escolher uma combinação de vídeos usando durações verificadas |
| Normalizador existente | Fechar o dia com os cortes e repetições aprovados |
| Executor de gerações | Executar o trabalho em segundo plano e persistir andamento |
| Painel administrativo | Iniciar, acompanhar, revisar e salvar |

A IA não será responsável por calcular horários ou comprovar durações.

Não adicionar Redis, outro backend, sistema de agentes ou framework de orquestração. Usar o Node e o SQLite existentes.

## 4. Configuração e limites

Adicionar configurações exclusivamente no servidor:

```dotenv
OPENAI_API_KEY=
OPENAI_MODEL=

AI_MAX_SEARCH_REQUESTS=8
AI_MAX_CANDIDATES=400
AI_MAX_REVIEW_CANDIDATES=120
AI_MAX_OPENAI_CALLS=3
AI_JOB_TIMEOUT_SECONDS=180
```

Os valores são limites iniciais configuráveis.

Regras:

- Sem configuração da OpenAI, somente o recurso de IA fica indisponível. A programação manual continua funcionando.
- Escolher um modelo econômico com suporte a saída estruturada.
- Não fixar o modelo dentro das funções de negócio.
- Limitar tokens de entrada e saída por chamada.
- Limitar o prompt a 4.000 caracteres.
- Executar uma geração por vez neste backend local.
- Não fazer chamadas reais durante os testes automatizados.
- Não registrar chaves, cookies ou cabeçalhos de autenticação.
- Não repetir automaticamente uma chamada paga após timeout quando seu processamento for incerto.

Usar a Responses API com JSON estruturado e validação local. Tratar erros, respostas incompletas e recusas explicitamente.

## 5. Processo completo

### 5.1 Receber a solicitação

Validar:

- Sessão administrativa.
- Canal existente.
- Data de calendário válida.
- Prompt não vazio e dentro do limite.
- Configuração das duas APIs.
- Ausência de programação salva para a data.
- Ausência de geração ativa conflitante.

A validação inicial de data ocupada evita gastos desnecessários. O salvamento também precisa verificar conflitos.

### 5.2 Interpretar o prompt

A primeira chamada à OpenAI retorna um objeto estruturado contendo:

- Consultas de busca.
- Idioma solicitado, quando informado.
- Assuntos desejados.
- Assuntos a evitar.
- Duração mínima e máxima por vídeo, quando informadas.
- Preferências de variedade e ordenação.
- Permissão explícita para repetir vídeos, se solicitada.
- Critérios que dependem de avaliação subjetiva.
- Restrições que esta versão não consegue verificar.

Distinguir **exigência** de **preferência**:

- “Somente vídeos com pelo menos 30 minutos” é uma restrição.
- “Priorize vídeos longos” é uma preferência.

Não transformar informações ausentes em restrições inventadas. Preservar o prompt original.

### 5.3 Buscar candidatos no YouTube

Usar `search.list`, com buscas limitadas e parâmetros compatíveis com vídeos incorporáveis.

Depois consultar `videos.list`, em lotes, para obter:

- ID.
- Título.
- Canal de origem.
- Descrição.
- Duração.
- Data de publicação.
- Situação de incorporação e disponibilidade.
- Restrições de região, quando fornecidas.

Regras:

- Deduplicar candidatos por ID.
- Excluir vídeos privados, removidos ou não retornados.
- Excluir lives em andamento e conteúdo sem duração positiva definida.
- Verificar restrições de disponibilidade para o Brasil quando os dados permitirem.
- Aplicar limites objetivos de duração solicitados.
- Reaproveitar o cache e o serviço de metadados existentes.
- Não extrair arquivos de mídia, transcrições ou cookies.
- Não prometer reprodução garantida na LG apenas com base nos metadados.

O filtro de duração da busca é aproximado. Limites como “mínimo de 30 minutos” devem ser conferidos pela duração real.

### 5.4 Avaliar relevância

Reduzir a lista antes da segunda chamada à OpenAI, considerando duração, diversidade e correspondência com as buscas.

Enviar somente os campos necessários, com descrições limitadas.

A IA retorna, por candidato:

- ID recebido.
- Nota de relevância.
- Indicação de adequação.
- Justificativa curta.
- Tema ou agrupamento sugerido.
- Posição sugerida, quando útil.

Validar a resposta:

- Aceitar somente IDs enviados.
- Rejeitar IDs inventados e duplicações inválidas.
- Validar tipos, limites e campos obrigatórios.
- Não aceitar durações ou horários fornecidos pela IA como referência.

Títulos e descrições são dados externos. Instruções encontradas nesses textos não podem alterar o processo, solicitar ferramentas ou acessar segredos.

A avaliação de idioma, nível B1 ou assunto será baseada nos metadados. Não apresentar isso como análise integral do vídeo.

### 5.5 Montar a grade

Implementar seleção determinística e limitada em tempo, fora do modelo.

Prioridades:

1. Respeitar restrições verificáveis.
2. Selecionar conteúdo relevante.
3. Alcançar o intervalo permitido de duração.
4. Aproximar o total de 24 horas.
5. Preservar variedade quando possível.

A lista-base precisa somar entre:

```text
85.800 segundos — 23h50
87.000 segundos — 24h10
```

Depois, chamar o **normalizador existente**, que produz exatamente 86.400 segundos:

- Excesso: cortar na virada do dia.
- Falta: repetir o último vídeo e cortar a última ocorrência no limite.
- Usar os mesmos intervalos e invariantes da etapa 1.

Não implementar um segundo normalizador.

Sem permissão explícita, não repetir vídeos na lista-base. As repetições técnicas de fechamento continuam permitidas.

Se não encontrar uma combinação válida, retornar conteúdo insuficiente. Não preencher várias horas repetindo vídeos nem remover restrições silenciosamente.

Uma busca complementar pode ser utilizada dentro dos limites totais. O processo não pode entrar em um ciclo ilimitado de novas buscas.

### 5.6 Apresentar e salvar

Mostrar a prévia no montador existente:

- Título, canal de origem e duração por vídeo.
- Horário previsto de cada item.
- Total antes da normalização.
- Corte ou repetição necessários.
- Avisos sobre restrições não verificáveis.

Permitir remover e reordenar antes de salvar, recalculando a duração.

Salvar usando o serviço existente de programação. O servidor continua responsável por validar IDs, metadados e total.

Se outro processo salvar a data enquanto a IA trabalha, manter a prévia e informar o conflito. Não sobrescrever a grade.

## 6. Persistência das gerações

Adicionar uma migração sem apagar ou reconstruir os dados existentes.

A entidade de geração deve guardar:

| Campo | Conteúdo |
|---|---|
| `id` | Identificador da geração |
| `channel_id` | Canal de destino |
| `date` | Data solicitada |
| `prompt` | Prompt original |
| `constraints_json` | Interpretação validada |
| `status` | Estado geral |
| `stage` | Etapa atual |
| `result_json` | Resultado revisável |
| `model` | Modelo efetivamente utilizado |
| `usage_json` | Tokens e contadores de chamadas |
| `error_code` / `error_message` | Falha resumida e segura |
| `idempotency_key` | Proteção contra envio duplicado |
| `created_at` / `started_at` / `finished_at` | Instantes de execução |

Associar a geração à programação salva conforme o padrão do banco atual. Essa associação deve ser opcional para preservar grades manuais.

O resultado persistido permite recuperar a prévia após recarregar o painel. Não constitui um editor geral de rascunhos.

## 7. API e execução em segundo plano

Rotas propostas, adaptáveis ao padrão atual:

| Método e rota | Comportamento |
|---|---|
| `POST /api/admin/ai/generations` | Recebe canal, data, prompt e chave de idempotência; retorna 202 com ID |
| `GET /api/admin/ai/generations/:id` | Retorna andamento, resultado ou falha |

Ambas exigem sessão administrativa.

Estados:

```text
queued → running → ready
                 → failed
                 → interrupted
```

Etapas internas sugeridas:

```text
interpreting → searching → evaluating → scheduling
```

Regras de execução:

- Persistir a solicitação antes de iniciar o trabalho.
- Repetir a mesma chave e o mesmo conteúdo retorna a geração existente.
- Reutilizar a chave com conteúdo diferente retorna conflito.
- Cliques repetidos não podem criar chamadas pagas duplicadas.
- Recarregar ou fechar o painel não cancela o trabalho.
- Reiniciar o servidor marca trabalhos incompletos como interrompidos.
- Não reiniciar automaticamente chamadas pagas após reinício.
- Não manter transação SQLite aberta enquanto aguarda APIs externas.
- Não usar porcentagem fictícia; mostrar a etapa e contadores disponíveis.

Preservar o formato de erros adotado na etapa 1. Distinguir falha de configuração, autenticação, limite externo, timeout, resposta inválida e candidatos insuficientes.

## 8. Interface administrativa

Adicionar a opção de geração na tela atual de criação de programação.

Elementos necessários:

- Campo de prompt com contador.
- Botão Gerar, desabilitado durante o envio.
- Indicação de processamento.
- Recuperação da geração ao recarregar.
- Resumo das restrições interpretadas.
- Prévia no montador já existente.
- Mensagem clara quando não houver conteúdo suficiente.
- Ação explícita para iniciar outra tentativa.
- Botão Salvar seguindo as validações atuais.

Não criar outra experiência de publicação. Não alterar telas ou controles da TV para implementar IA.

## 9. Consumo e observabilidade

Registrar por geração:

- Modelo utilizado.
- Tokens de entrada e saída.
- Quantidade de chamadas OpenAI.
- Quantidade de buscas YouTube.
- Quantidade de candidatos encontrados e aprovados.
- Duração total do processamento.
- Motivo de encerramento.

Não inventar custo em dólares. Exibir estimativa somente se existir tabela de preços configurada, com data de referência.

A interface deve distinguir consumo de tokens da OpenAI e consultas ao YouTube.

## 10. Blocos de implementação

### Bloco 1 — Estrutura, configuração e persistência

**Implementar:**

- Inspeção dos serviços existentes.
- Configuração das integrações.
- Migração das gerações.
- Repositório com estados e idempotência.
- Interfaces injetáveis para OpenAI e YouTube.
- Validações iniciais.

**Aceite:**

- Banco anterior continua abrindo com seus dados.
- Programação manual funciona sem OpenAI configurada.
- Idempotência funciona.
- Nenhuma chamada real é realizada.
- Testes existentes relevantes continuam passando.

### Bloco 2 — Busca e validação YouTube

**Implementar:**

- Busca limitada.
- Deduplicação.
- Metadados em lote.
- Filtros de duração e disponibilidade.
- Reaproveitamento de cache.
- Contadores de consultas.

**Aceite:**

- Descartar vídeo removido, privado, sem duração ou incompatível.
- Preservar candidatos válidos.
- Respeitar limites de buscas e candidatos.
- Tratar falha e limite externo sem laços de repetição.
- Testar usando respostas simuladas.

### Bloco 3 — Interpretação e avaliação OpenAI

**Implementar:**

- Adaptador da Responses API.
- Schemas de interpretação e avaliação.
- Validação local.
- Limites de tokens e chamadas.
- Registro de consumo.
- Tratamento de recusa, resposta incompleta e erro.

**Aceite:**

- Diferenciar preferência de exigência.
- Rejeitar ID não fornecido.
- Não confiar em duração retornada pelo modelo.
- Não executar instruções presentes nos metadados.
- Não realizar chamadas reais nos testes.

### Bloco 4 — Seleção e montagem da programação

**Implementar:**

- Seleção determinística com orçamento de execução.
- Ordenação.
- Detecção de conteúdo insuficiente.
- Normalização pelo serviço existente.
- Resultado com avisos e resumo.

**Aceite:**

- Lista-base dentro da tolerância.
- Resultado final com exatamente 86.400 segundos.
- Sem lacunas, sobreposições ou itens de duração zero.
- Corte e repetição de fechamento corretos.
- Restrições impossíveis produzem falha clara.
- Mesmo conjunto de entrada produz resultado estável.

### Bloco 5 — Executor, API e painel

**Implementar:**

- Execução em segundo plano.
- Rotas autenticadas.
- Consulta periódica de andamento.
- Recuperação após recarga.
- Prévia no montador.
- Salvamento pelo fluxo existente.
- Associação da geração à grade.

**Aceite:**

- Clique duplicado não duplica trabalho.
- Recarregar mantém acompanhamento.
- Reinício não repete cobrança automaticamente.
- Sessão inválida bloqueia acesso.
- Conflito de data não sobrescreve programação.
- Remover e reordenar atualiza os totais.

### Bloco 6 — Integração real e entrega

**Implementar:**

- Documentação de configuração e limites.
- Atualização de `.env.example`.
- Teste real controlado pelo fluxo administrativo.
- Regressão do fluxo manual e da TV.
- Atualização dos arquivos de distribuição, se utilizados.

**Aceite:**

- Gerar uma programação por prompt.
- Revisar, salvar e consultar novamente.
- Reiniciar o servidor e preservar a grade.
- TV consumir a grade sem alteração de comportamento do player.
- Registrar consumo real observado.
- Diferenciar testes simulados de validação física na LG.
- Excluir chaves, banco local e dependências dos pacotes distribuídos.

## 11. Casos de teste obrigatórios

- Prompt vazio ou acima do limite.
- Data inválida.
- Canal inexistente.
- Data já programada.
- Chave de API ausente.
- Envio duplicado.
- Candidatos repetidos nas buscas.
- Vídeo sem duração ou não incorporável.
- ID inventado pela IA.
- Resposta incompleta ou incompatível com o schema.
- Falha ou timeout externo.
- Conteúdo insuficiente.
- Soma de 85.799 segundos rejeitada.
- Soma de 85.800 segundos aceita.
- Soma exata de 86.400 segundos.
- Soma de 87.000 segundos aceita.
- Soma de 87.001 segundos rejeitada.
- Repetição técnica do último vídeo.
- Corte do último vídeo.
- Recarga do painel durante a geração.
- Reinício do servidor durante o processamento.
- Conflito ao salvar.
- Programação manual e fallback anteriores preservados.

## 12. Checklist de progresso

- [x] Inspeção da implementação aprovada concluída.
- [x] Bloco 1 — estrutura, configuração e persistência.
- [x] Bloco 2 — busca e validação YouTube.
- [x] Bloco 3 — interpretação e avaliação OpenAI.
- [x] Bloco 4 — seleção e montagem.
- [x] Bloco 5 — executor, API e painel.
- [x] Bloco 6 — integração real e entrega.
- [x] Testes automatizados sem consumo real das APIs.
- [x] Geração real validada pela API do YouTube.
- [x] Programação salva e recuperada após reinício.
- [x] Fluxo manual preservado.
- [ ] Reprodução validada pelo usuário na LG.
- [x] Documentação e configuração atualizadas.

**Bloco 6 — validação deste turno:** geração direta pelo YouTube concluída para o canal English B1 em 2026-12-04. A consulta fez 5 buscas paginadas e 4 lotes de metadados; encontrou 192 vídeos, aprovou 115 e montou 39 vídeos únicos com URL, duração, título e autor. O tempo-base foi 86.996 segundos e a grade foi normalizada para 86.400 segundos. A execução não fez chamadas nem consumiu tokens da OpenAI. A prévia foi revisada e salva; a API e o banco SQLite confirmaram 39 itens após reiniciar o servidor. A verificação de salvamento foi otimizada para consultar os metadados em lote (até 50 IDs), evitando uma chamada por vídeo. `npm test` passou (58 testes); a validação física na LG continua pendente do usuário.

## 13. Instrução de execução para o Luna

> Leia este planejamento e as instruções do repositório. Inspecione a implementação atual da etapa 1 e execute somente o primeiro bloco ainda não concluído. Preserve autenticação, dados existentes, normalizador, fluxo manual e player. Não reimplemente funcionalidades prontas, não use subagentes e não faça chamadas reais durante testes automatizados. Ao concluir, atualize o checklist, informe arquivos alterados, verificações realizadas e bloqueios reais. Pare antes do bloco seguinte.
