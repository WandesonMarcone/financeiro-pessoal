# Progresso

Atualizado em 11/12/2026.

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

## Pendências honestas

1. Deploy das edge functions alteradas na fase 2 (decisão do dono já
   dada no pacote; a parte dos apelidos foi resolvida com a
   substituição aprovada da tabela vazia e a migration corretiva
   `20261211130000`).
2. Integração Gmail/Outlook para buscar documentos.
3. Atualização do `pdfjs-dist` para a linha 6.x, com teste de documento real.
4. O keep-alive reduz o risco de pausa do plano Free, sem garantia oficial;
   só o plano pago do Supabase garante não pausar.
