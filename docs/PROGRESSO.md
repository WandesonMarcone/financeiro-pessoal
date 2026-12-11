# Progresso

Atualizado em 11/12/2026.

## Estado atual (Fluxo)

O app atual é o **Fluxo**, reconstruído no início de dezembro de 2026 sobre
as tabelas `flux_*` do Supabase (projeto Financeiro Pessoal, plano Free),
publicado no GitHub Pages. Os documentos de outubro de 2026 nesta pasta
descrevem o sistema familiar anterior: o schema antigo continua no banco,
mas o app atual não o usa. Em caso de divergência, vale o código em `src/`.

Funciona hoje: login com cadastro fechado, backup/restauração,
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
- Migration idempotente `20261211120000_flux_document_aliases.sql`
  (RLS por usuário, unique `user_id+raw_description`, sem acesso para
  `anon`); `test:db` passou a exigir a tabela. **Aplicar em produção é
  decisão posterior do dono.**
- Edge functions revisadas: autenticação e propriedade do documento já
  estavam corretas; a fase 2 adicionou limites de tamanho/tipo
  (texto, imagens de página, arquivo de 20 MB; nota só JPEG/PNG/WebP) e
  removeu o detalhe interno de erro das respostas. **Só vale após deploy
  das funções.** Registrado sem correção: sem limite de análises por
  usuário (custo de IA/Drive), `xlsx@0.18.5` antigo e `analyze-receipt`
  legada exigindo vínculo familiar de outubro.

## Pendências honestas

1. Aplicar a migration dos apelidos em produção e fazer deploy das edge
   functions alteradas (decisões do dono).
2. Importação de extrato OFX/CSV.
3. Integração Gmail/Outlook para buscar documentos.
4. Atualização do `pdfjs-dist` para a linha 6.x, com teste de documento real.
5. O keep-alive reduz o risco de pausa do plano Free, sem garantia oficial;
   só o plano pago do Supabase garante não pausar.
