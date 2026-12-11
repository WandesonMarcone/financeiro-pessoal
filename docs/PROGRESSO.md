# Progresso

Atualizado em 11/12/2026.

## Estado atual (Fluxo)

O app atual é o **Fluxo**, reconstruído no início de dezembro de 2026 sobre
as tabelas `flux_*` do Supabase (projeto Financeiro Pessoal, plano Free),
publicado no GitHub Pages. Os documentos de outubro de 2026 nesta pasta
descrevem o sistema familiar anterior: o schema antigo continua no banco,
mas o app atual não o usa. Em caso de divergência, vale o código em `src/`.

Funciona hoje: login, visão geral do mês atual, lançamentos manuais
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

## Pendências honestas

1. Importação de extrato OFX/CSV (fase 2).
2. Integração Gmail/Outlook para buscar documentos.
3. Atualização do `pdfjs-dist` para a linha 6.x, com teste de documento real.
4. `flux_document_aliases` é usada pelo app, mas não há migration dela neste
   repositório; criar e aplicar a migration é decisão à parte.
5. O keep-alive reduz o risco de pausa do plano Free, sem garantia oficial;
   só o plano pago do Supabase garante não pausar.
