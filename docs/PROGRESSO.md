# Progresso

Atualizado em 16/12/2026.

## Estado atual (Fluxo)

O app atual é o **Fluxo**, reconstruído no início de dezembro de 2026 sobre
as tabelas `flux_*` do Supabase (projeto Financeiro Pessoal, plano Free),
publicado no GitHub Pages. Os documentos de outubro de 2026 nesta pasta
descrevem o sistema familiar anterior: o schema antigo continua no banco,
mas o app atual não o usa. Em caso de divergência, vale o código em `src/`.

Funciona hoje: login com cadastro fechado, backup/restauração,
importação de extrato OFX/CSV com prévia e dedupe,
visão geral do mês atual, lançamentos manuais
(conta/categoria escolhíveis, editar e excluir), contas, cartões, contas
recorrentes, documentos com upload privado, análise e conferência antes de
importar, e sincronização de documentos com o Drive.

Em 11/12/2026 entrou o keep-alive diário do Supabase (09:17 de Brasília),
para o projeto Free não ser pausado por inatividade.

## Fase 1 de atualização (dezembro de 2026)

- Datas e mês dinâmicos (nada mais de dezembro de 2026 fixo no código).
- Fim dos lançamentos de demonstração; estados vazios honestos.
- Lançamento manual com seletor de conta; editar e excluir com confirmação.
- Totais da visão geral recortados pelo mês atual.
- Botão morto de importação OFX/CSV removido; configurações dizem “Em breve”.
- Testes reais (`node:test`) das regras de dinheiro/datas e checagem local
  das migrations `flux_*`; o CI roda os dois.
- Leitor de PDF fora do pacote inicial (carregamento preguiçoso).
- Dependências menores atualizadas; `pdfjs-dist` 4→6 fica para PR separada.

## Fase 2 de atualização (dezembro de 2026)

- Cadastro fechado no app: a tela de login só entra e recupera senha
  (fechar também nas configurações de Auth do Supabase é passo do dono).
- Backup completo em JSON (sem os arquivos dos documentos, só metadados),
  CSV de lançamentos para planilha e restauração mesclada com dedupe por
  conteúdo/`external_key`, remapeamento de IDs, resumo antes de confirmar
  e nenhum dado existente apagado ou sobrescrito. Lógica pura testada
  (`tests/backup.test.mjs`: round-trip, dedupe, arquivo inválido, versão
  desconhecida, CSV).
- Apelidos de documentos: a verificação somente leitura em produção
  (11/12/2026) mostrou que `flux_document_aliases` já existia (vazia,
  RLS ativado), mas com schema diferente do assumido pelo app —
  `alias`/`alias_normalized`/`canonical_name`/`document_type`, unique
  `user_id+alias_normalized`, sem `raw_description` nem `installment_*`.
  Ou seja: **salvar apelido estava quebrado em produção** e a primeira
  versão da migration falharia se aplicada. Correção: app alinhado ao
  schema real com mapeamento na fronteira do banco (`src/aliases.ts`,
  testado em `tests/aliases.test.mjs`; formato interno e do backup
  inalterados) — o apelido volta a funcionar com o merge, sem migration.
  A migration idempotente `20261211120000_flux_document_aliases.sql`
  registra o schema real; aplicá-la é quase um no-op, só fecha o acesso
  de `anon` (hoje com grants amplos) e troca as políticas da role
  `public` por owner para `authenticated`. `test:db` exige a tabela.
  Episódio na aplicação (11/12/2026): entre a verificação das 10:43 BRT
  e a aplicação por volta das 10:58 BRT, a tabela foi recriada por
  origem desconhecida no schema antigo (`raw_description` +
  `installment_*`, políticas `aliases_*_own`), continuando vazia
  (0 linhas); a aplicação da 120000 falhou sem alterar nada. Com
  aprovação do dono, a tabela vazia foi substituída pelo schema
  aprovado no painel, com trava de tabela vazia, e a migration
  corretiva `20261211130000_flux_document_aliases_substituicao.sql`
  registra essa substituição no repo: ela só dropa/recria se a tabela
  estiver no schema antigo **e vazia**, aborta com exceção se houver
  linhas ou schema híbrido, e é no-op se já estiver no schema
  aprovado. O `test:db` exige essa trava e veda `DROP TABLE` de
  tabelas `flux_*` fora dela.
- Edge functions revisadas: autenticação e propriedade do documento já
  estavam corretas; a fase 2 adicionou limites de tamanho/tipo
  (texto, imagens de página, arquivo de 20 MB; nota só JPEG/PNG/WebP) e
  removeu o detalhe interno de erro das respostas. **Só vale após deploy
  das funções.** Registrado sem correção: sem limite de análises por
  usuário (custo de IA/Drive), `xlsx@0.18.5` antigo e `analyze-receipt`
  legada exigindo vínculo familiar de outubro.

## Importação OFX/CSV (dezembro de 2026)

- Parsers puros em `src/importacao.ts` (testados em
  `tests/importacao.test.mjs`): OFX 1.x SGML e 2.x XML (STMTTRN,
  DTPOSTED, TRNAMT, FITID, NAME/MEMO, conta do arquivo só para exibir),
  CSV com delimitador detectado (`;`/`,`/tab), cabeçalho pt/en,
  débito/crédito separados ou coluna tipo, datas dd/mm/aaaa e
  aaaa-mm-dd, valores pt-BR e en; encoding UTF-8 com queda para
  windows-1252 (latin1 de banco BR). CSV sem cabeçalho reconhecível dá
  erro claro em vez de adivinhar colunas; linha inválida é reportada
  sem abortar o arquivo. Limites: 5 MB e 5.000 movimentações.
- Prévia obrigatória antes de gravar (Lançamentos → Importar OFX/CSV):
  conta destino, checkbox por linha (marcar/desmarcar todos), categoria
  editável por linha e resumo (novos, duplicados, totais do que entra).
  Duplicados por FITID/`external_key` não são selecionáveis (a unique
  `(user_id, source, external_key)` barraria); duplicados por conteúdo
  com contagem vêm desmarcados mas podem ser remarcados (compra igual
  repetida pode ser legítima); duplicados dentro do arquivo também são
  marcados. Reimportar o mesmo arquivo marca tudo como já importado.
  Nada existente é apagado ou sobrescrito; se a importação cair no
  meio, reimportar não duplica.
- Sugestões sem IA: descrição de exibição pelo apelido conhecido
  (`flux_document_aliases`) e categoria mais usada no histórico com a
  mesma descrição normalizada; sem histórico, sem categoria (editável
  na prévia). Nenhuma categoria nova é inventada.
- Sem migration: `flux_transactions` já tinha `external_key`, `source`
  com `ofx`/`csv` e `category_id` opcional. A chave gravada é
  `ofx|csv:<conta>:<FITID>` ou hash de conteúdo + ocorrência.

## Recorrências que geram lançamentos (dezembro de 2026)

- Calendário/plano puros em `src/recorrencias.ts` (testados em
  `tests/recorrencias.test.mjs`): mensal com dia 29/30/31 caindo no
  último dia do mês curto sem pular/duplicar, anual 29/02 -> 28/02,
  “hoje” em America/Sao_Paulo. O modelo real é
  `flux_recurring_transactions` (monthly/yearly, `day_of_month`,
  `next_due_on` como âncora, `active`; sem data de início/fim nem
  cartão).
- Geração ao abrir o app e pelo botão “Gerar agora”
  (Configurações → Contas recorrentes), com resumo: ocorrências
  vencidas e de hoje, janela retroativa de 92 dias (ocorrência mais
  antiga não é gerada) e teto de 200 por rodada. Cada ocorrência
  nasce `status='pending'`, `source='recurring'` e
  `external_key='recurring:<id>:<data>'`; a unique
  `(user_id, source, external_key)` garante que gerar de novo nunca
  duplica. Inativa não gera; futuras aparecem só como previsão na
  tela de recorrentes.
- **Migration necessária, não aplicada por esta PR:**
  `20261211140000_flux_transactions_status_recorrencias.sql` adiciona
  `status` (`paid` default/`pending`/`ignored`) e aceita
  `source='recurring'`, sem apagar nem alterar dados existentes. Sem
  ela, o app detecta a ausência e **não gera nada** (avisa em
  Configurações) — nenhum lançamento nasce “pago” disfarçado. Merge
  antes da aplicação é seguro; a funcionalidade só liga depois.
- Alertas dentro do app (sem push/e-mail, não há infra): bloco
  Vencimentos na visão geral só quando há pendência (atrasados, vence
  hoje, próximos 7 dias, com valores e marcar pago/recebido em um
  clique) e contador no menu quando há atrasado/vence hoje.
- Totais do mês separam realizado (paid) de a vencer (pending);
  pendente não infla receita/despesa realizada. Marcar pago mantém a
  data do vencimento como data do lançamento.
- Editar ocorrência gerada usa o formulário existente; “Descartar”
  marca `status='ignored'` sem apagar a linha, então ela não renasce
  na próxima geração. Limitação honesta: não há tela para listar/
  desfazer descartadas nem para desativar/editar a recorrência em si
  (só cadastrar); valor variável gera com o valor cadastrado e aviso
  nas notas para conferir antes de pagar.

## Pendências honestas

1. Aplicar a migration `20261214170000` (cartão/fatura/parcelas) no
   Supabase para ligar compra no cartão e pagamento de fatura —
   decisão e passo do dono, como nas migrations anteriores. (A de
   status/recorrências, `20261211140000`, foi aplicada em 11/12/2026.)
2. Integração Gmail/Outlook para buscar documentos: código pronto em PR
   (somente leitura; ver seção própria abaixo), aguardando configuração
   do dono para ligar.
3. Atualização do `pdfjs-dist` para a linha 6.x, com teste de documento real.
4. O keep-alive reduz o risco de pausa do plano Free, sem garantia oficial;
   só o plano pago do Supabase garante não pausar.

## Navegação por mês e saldo por conta (dezembro de 2026)

- Mês selecionado global (padrão: mês atual em America/Sao_Paulo),
  setas anterior/próximo e botão “Hoje”. Visão geral (totais realizado
  vs a vencer) e lista de lançamentos refletem o mês navegado, com
  “Nenhum lançamento em <mês>” quando vazio. O bloco Vencimentos
  continua sobre pendências reais, independente do mês navegado.
  Novo lançamento sugere data dentro do mês navegado (hoje / último
  dia / dia 1).
- Saldo por conta na visão geral: `opening_balance_cents` (já existia
  em `flux_accounts`, editável no cadastro da conta, pode ser
  negativo e já viajava no backup — **sem migration**) + receitas
  pagas − despesas pagas até hoje. Pendentes só na projeção rotulada;
  ignorados fora de tudo; lançamento sem conta (ex.: compra de cartão
  importada de fatura) não entra em nenhum saldo, com aviso de
  contagem. Mês navegado ≠ atual mostra o fechamento do mês por conta
  (pagos até o fim dele), rotulado à parte do saldo atual.
- Lógica pura em `src/finance.ts` (`addMonths`, `monthBounds`,
  `suggestedDateForMonth`, `accountBalance`), testada em
  `tests/finance.test.mjs`: virada dez→jan, fevereiro bissexto,
  pendente/ignorado fora do saldo, projeção, fechamento e saldo
  inicial negativo.

## Fatura de cartão e compras parceladas (dezembro de 2026)

- Modelo real encontrado: `flux_credit_cards` já tinha
  `limit_cents`/`closing_day`/`due_day` editáveis, mas
  `flux_transactions` não tinha vínculo com cartão — compra importada
  de fatura nascia sem conta e sem cartão. Migration idempotente
  `20261214170000_flux_cartao_fatura_parcelas.sql` (na PR, **sem
  aplicar**): `credit_card_id`, `installment_group_id/number/count`,
  `invoice_cycle` (YYYY-MM do fechamento, gravado na criação) e
  `is_invoice_payment`, com índices; fechamento/vencimento/limite só
  se faltarem em produção. Sem a migration, o app sonda a coluna e
  desativa compra no cartão/fatura com aviso honesto — nunca grava
  como despesa de conta.
- Regra anti-dupla-contagem: a compra é a despesa (totais do mês da
  compra/parcela, conta nula); o pagamento da fatura é saída da conta
  (`is_invoice_payment`), dentro do saldo e fora dos totais do mês
  (`totalsForMonth` ignora pagamento de fatura).
- Parcelado 2–24x por valor total ou da parcela, resto na primeira
  (3x de R$ 100,00 = 33,34+33,33+33,33), datas mensais prendendo dia
  31 no mês curto e cruzando dez→jan, `external_key`
  `installment:<grupo>:<n>` (gerar de novo não duplica). Excluir
  parcela pergunta só ela ou as restantes; editar uma não reescreve
  as outras.
- Fatura por cartão/ciclo na visão geral (bloco só com cartão):
  aberta/fechada/parcial/paga, navegação entre ciclos, limite usado
  (inclui parcelas futuras), pagar com conta/data/valor (parcial com
  restante), desfazer pagamento excluindo o registro. Fatura fechada
  não paga entra nos Vencimentos e no contador; sem conta vinculada,
  é compromisso separado fora da projeção das contas.
- Compra importada de documento de fatura passa a vincular ao cartão
  (conta nula, ciclo calculado, parcela i/N quando extraída), com
  queda para o comportamento antigo sem a migration.
- Backup exporta/restaura os campos novos com remapeamento do cartão
  e dedupe por `external_key`; backup antigo continua restaurável;
  sem a migration no banco, restaura sem o vínculo e avisa a contagem.
- Lógica pura em `src/cartao.ts`, testada em `tests/cartao.test.mjs`
  (9 testes: fechamento vs dia seguinte, vencimento em mês curto,
  resto, dez→jan, estados da fatura, anti-dupla-contagem, parcial,
  uso do limite, dues e backup). Suíte total: 57 testes.

## Transferência entre contas e relatórios por categoria (dezembro de 2026)

- Modelo real encontrado: `flux_transactions` já aceitava
  `kind='transfer'` desde a migration inicial, mas sem grupo/direção
  — transferência importada de documento nascia solta, era filtrada
  fora da tela e não movia saldo. Migration idempotente
  `20261214220000_flux_transferencia_entre_contas.sql` (na PR, **sem
  aplicar**): `transfer_group_id`, `transfer_leg` ('out'/'in'),
  `transfer_counterpart_account_id` e índice do grupo; o check de
  `kind` é localizado pelo conteúdo e recriado com 'transfer', caso
  produção divirja do repo. Sem a migration, o app sonda a coluna e
  desativa a transferência com aviso — nunca grava como
  despesa/receita. Relatórios são só leitura e funcionam sem ela.
- Regra de ouro: transferência não é receita nem despesa. Fora dos
  totais do mês (`totalsForMonth` ignora `kind='transfer'`) e dos
  relatórios; dentro do saldo das duas contas com o sinal da perna
  (`accountBalance`). Perna sem direção (antiga/importada) não move
  saldo — não adivinhamos para onde o dinheiro foi — e agora aparece
  na lista em vez de sumir.
- Formulário no lançamento manual: tipo "Transferência entre
  contas", origem/destino diferentes (validado), valor, data,
  descrição opcional. Duas pernas em insert único (atômico),
  `external_key` `transfer:<grupo>:out|in` (gravar de novo não
  duplica; se uma perna falhar de verdade, a outra é desfeita para
  não sobrar órfã). Lista colapsa o par numa linha "origem →
  destino"; editar/excluir mexem nas duas pernas juntas.
- Relatórios por categoria na visão geral, seguindo o mês navegado:
  despesas/receitas com valor, % do realizado e barra, "Sem
  categoria" própria, comparação com o mês anterior (R$ e %; mês
  anterior zero = sem percentual inventado, categoria que caiu a
  zero continua visível), pendente separado e rotulado. Fora:
  transferência, pagamento de fatura, ignorado. Clique na categoria
  filtra Lançamentos do mês (inclusive "Sem categoria"). Estado
  vazio honesto; grade de duas colunas no desktop, uma no celular.
- Backup exporta/restaura as pernas com grupo e contrapartida
  remapeada, dedupe por `external_key`; backup antigo continua
  restaurável; sem a migration no banco, restaura sem grupo/direção
  e avisa a contagem. CSV assina a perna que sai como negativa.
- Lógica pura em `src/transferencia.ts` e `src/relatorios.ts`,
  testada em `tests/transferencia-relatorios.test.mjs` (10 testes:
  pernas/chaves, origem=destino recusado, fora dos totais/relatório
  e dentro dos dois saldos, perna sem direção, colapso da lista,
  soma/percentual/sem categoria, comparação incl. anterior zero,
  pendente fora do realizado, mês vazio, backup sem duplicar).
  Suíte total: 67 testes.

## Categorias próprias + PWA no celular (15/12/2026)

- Modelo real de `flux_categories`: `name`, `kind`
  ('income'|'expense'), `color`, `parent_id`, `slug`, `is_system`,
  `sort_order`, unique `(user_id, name, kind)`, RLS por usuário; o
  catálogo do sistema é semeado pelo app. Faltava só arquivar:
  migration idempotente `20261215210000_flux_categorias_proprias.sql`
  (na PR, **sem aplicar**) adiciona `archived_at` (+ colunas do
  catálogo só se faltarem, default de `is_system` vira false para
  linhas novas e índice). Sem ela, o app sonda a coluna e desativa
  só o arquivar com aviso; criar/renomear/cor/tipo/excluir funcionam.
- Configurações → Categorias: criar, renomear, cor de paleta fechada,
  subcategoria opcional, uso visível (lançamentos/recorrentes/
  subcategorias), arquivar/reativar e excluir. Regras puras em
  `src/categorias.ts`: duplicado no mesmo tipo recusado sem acento/
  caixa (arquivada com o mesmo nome manda reativar), trocar tipo só
  sem uso, excluir só própria sem uso e sem filhas, categoria do
  sistema nunca excluída (o app semearia de volta; renomear mantém o
  slug para não renascer). Excluir/trocar tipo conferem o uso no
  banco antes (`countCategoryUsage`: lançamentos, recorrentes,
  documentos, filhas), porque a tela não carrega ocorrência
  descartada nem documento.
- "+ Nova categoria" dentro do formulário de lançamento: cria e já
  seleciona, sem perder o digitado. Arquivada some de todos os
  seletores (lançamento, importação, recorrência, documentos) e
  continua no relatório (com a cor na barra), no histórico e no
  filtro de Lançamentos marcada "(arquivada)"; editando lançamento
  antigo dela, ela continua selecionável só para ele.
- Backup exporta/restaura `color`/`archived_at`; dedupe de categoria
  por nome normalizado (sem acento/caixa) + tipo; sem a migration no
  banco, arquivada entra ativa e o resumo conta quantas; backup
  antigo continua restaurável.
- PWA: `public/manifest.webmanifest` (nome Fluxo, pt-BR, standalone,
  theme `#203631`, background `#f4f6f3`, `start_url`/`scope`
  relativos ao subpath `/financeiro-pessoal/`), ícones 192/512/
  maskable/apple-touch gerados por `scripts/generate-icons.py` da
  identidade atual (quadrado lima com F sobre o fundo escuro) e metas
  iOS/Android no `index.html` via `%BASE_URL%`.
- Service worker `public/sw.js`: precache só do casco, navegação
  network-first com fallback offline, arquivos com hash cache-first
  com atualização em segundo plano, atualização do SW só com aceite
  da tela ("nova versão disponível" → Atualizar) e limpeza de caches
  antigos. **Nunca** cacheia Supabase, outra origem ou método
  diferente de GET. Registro só em produção HTTPS
  (`src/pwa.ts`), sem quebrar dev/preview.
- Instalação: convite pelo `beforeinstallprompt` (dispensável por 30
  dias), instruções de iPhone (Compartilhar → Adicionar à Tela de
  Início) e painel em Configurações. Offline abre o casco e avisa
  que os dados precisam de internet — nada fingido como salvo.
- Testes em `tests/categorias-pwa.test.mjs` (10 novos: duplicado
  normalizado, uso, travas de tipo/exclusão, arquivada fora do
  seletor e dentro do relatório, backup sem duplicar, decisões PWA,
  manifest/ícones reais, SW sem Supabase e sem skipWaiting
  automático, index.html pelo BASE_URL). Suíte total: 77 testes.


## E-mail Gmail/Outlook (dezembro de 2026, aguardando configuração)

- Configurações → **E-mail**: conectar Gmail (`gmail.readonly`) e/ou
  Outlook (`Mail.Read` + `offline_access`), termos de busca editáveis,
  janela de 7–90 dias (padrão 30) e **Buscar agora**. Até 50 mensagens
  examinadas e 20 anexos PDF/imagem (≤10 MB) por rodada; dedupe por
  provedor+mensagem+anexo e por conteúdo; e-mail sem anexo fora do
  escopo. Somente leitura de verdade: nada apaga, marca lido ou altera
  a caixa postal.
- Anexo vai para o bucket privado dos uploads e o documento nasce
  **pendente** em Documentos (mesmo fluxo de análise/revisão); nunca
  vira lançamento sem confirmação. Contador de pendentes de e-mail no
  próprio bloco, com atalho para Documentos.
- Segurança: refresh token cifrado (AES-GCM) em `flux_email_tokens`,
  tabela sem políticas para o cliente (só service role da edge
  function `email-documents`); `flux_email_connections` vira a parte
  segura (provedor, e-mail mascarado, status, última busca) com
  leitura só do dono e escrita só do servidor. State anti-CSRF de uso
  único (hash) + PKCE em `flux_email_oauth_states`, também sem
  políticas. Client ID/secret só em secrets da função. Desconectar
  apaga o token e revoga no Google (Microsoft: remoção manual do
  consentimento, orientada na tela). Token expirado = "Precisa
  reconectar". Backup nunca leva conexão/token nem ids da caixa postal.
- Migration `20261216100000_flux_email_documentos.sql` no repo, **sem
  aplicar**; edge function nova **sem deploy**; nenhum app OAuth ou
  secret criado. Sem isso, a tela mostra "aguardando configuração" com
  o que falta e a redirect URI exata. Passo a passo completo (Google
  Cloud, Microsoft Entra, secrets, deploy, limites gratuitos e o
  aviso de app não verificado — publicar o app para o refresh token
  não expirar em 7 dias) em `docs/EMAIL_DOCUMENTOS.md`.
- Busca automática não foi ligada: desenho futuro é um agendador
  gratuito chamando a função 1x/dia com secret de cron, decisão do dono.
- Lógica pura em `src/email.ts` com testes (`tests/email.test.mjs`);
  `test:db` exige RLS/revokes da migration de e-mail.
