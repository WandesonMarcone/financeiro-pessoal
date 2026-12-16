# Fluxo — finanças pessoais

Aplicativo pessoal de controle financeiro (React 19 + TypeScript + Vite),
publicado no GitHub Pages e com dados no Supabase (projeto
**Financeiro Pessoal**, plano Free). Cada usuário só enxerga os próprios
dados: as tabelas `flux_*` têm Row Level Security por usuário.

## O que existe hoje

- Login por e-mail/senha (Supabase Auth), **cadastro fechado**: a tela só
  entra e recupera senha; novos usuários só são criados pelo dono no painel.
- Visão geral com receitas, despesas e saldo do **mês navegado**
  (setas ‹ › e botão “Hoje”; padrão: mês atual em America/Sao_Paulo).
  A lista de lançamentos segue o mesmo mês, com estado vazio honesto.
  Novo lançamento nasce com data dentro do mês navegado (hoje no mês
  atual, último dia em mês passado, dia 1 em mês futuro).
- **Saldo por conta** na visão geral: saldo inicial (editável na conta,
  pode ser negativo; vai no backup) + receitas pagas − despesas pagas
  até hoje. Pendentes aparecem só na **projeção**, rotulada e separada;
  ignorados ficam fora de tudo. Navegando outro mês, cada conta mostra
  também o **fechamento** daquele mês (só pagos até o fim dele).
  Compra no cartão não mexe no saldo da conta até a fatura ser paga.
- Lançamentos manuais com conta e categoria escolhíveis, editáveis e
  excluíveis (valores sempre em centavos no banco).
- **Cartão, fatura e compras parceladas**: no lançamento, despesa pode
  ser paga com conta ou cartão. A **compra é a despesa** (conta nos
  totais do mês da compra/parcela, com categoria) e não mexe no saldo
  da conta; o **pagamento da fatura** é a saída da conta que quita a
  fatura e fica **fora dos totais de despesa** — nunca conta duas
  vezes. Compra parcelada em 2–24x informando o valor total ou o da
  parcela (resto na primeira, soma exata em centavos), descrição
  "nome (i/N)", cada parcela na fatura do ciclo dela; excluir uma
  parcela pergunta se exclui só ela ou as restantes do grupo, e
  editar uma não reescreve as outras. Bloco **Faturas** na visão geral
  (só quando há cartão): limite/usado/disponível, navegação entre
  ciclos, fatura aberta (parcial), fechada aguardando pagamento,
  parcialmente paga e paga, itens com parcela i/N, pagar escolhendo
  conta/data/valor (parcial permitido, com saldo restante) e desfazer
  pagamento. Compra após o fechamento cai na fatura seguinte;
  vencimento derivado do dia de vencimento (mês seguinte quando
  vencimento ≤ fechamento; mês curto cai no último dia). Fatura
  fechada não paga aparece nos **Vencimentos** e no contador, como as
  recorrências; sem conta vinculada ao cartão, ela é compromisso
  separado e não entra na projeção de nenhuma conta até o pagamento
  ser registrado. Depende da migration `20261214170000`
  (credit_card_id, installment_*, invoice_cycle, is_invoice_payment);
  sem ela aplicada, compra no cartão e pagamento de fatura ficam
  desativados com aviso — nunca viram despesa de conta disfarçada.
- **Transferência entre contas**: no lançamento, tipo
  "Transferência entre contas" com conta de origem e destino
  (diferentes), valor, data e descrição opcional. Grava as duas
  pernas ligadas por grupo (saída na origem, entrada no destino),
  que aparecem na lista como uma linha só "origem → destino".
  Transferência **não é receita nem despesa**: fica fora dos totais
  do mês e dos relatórios, e move o saldo das duas contas. Editar e
  excluir mexem nas duas pernas juntas. Depende da migration
  `20261214220000` (transfer_group_id, transfer_leg,
  transfer_counterpart_account_id); sem ela aplicada, a
  transferência fica desativada com aviso — nunca vira
  despesa/receita disfarçada.
- **Relatórios por categoria** na visão geral, seguindo o mês
  navegado: despesas e receitas por categoria com valor, % do total
  realizado e barra proporcional, "Sem categoria" como linha
  própria, comparação com o mês anterior (subiu/caiu em R$ e %; sem
  base no mês anterior, não inventa percentual) e pendente separado
  do realizado. Transferência, pagamento de fatura e ocorrência
  descartada ficam fora. Tocar numa categoria filtra a lista de
  lançamentos do mês. Só leitura: funciona sem migration nova.
- **Categorias próprias** em Configurações → Categorias: criar (também
  direto do formulário de lançamento, em "+ Nova categoria", sem perder
  o que já foi digitado), renomear, cor de uma paleta fechada (aparece
  no ponto e na barra do relatório), subcategoria opcional e contagem
  de uso por categoria. Nome duplicado no mesmo tipo é recusado sem
  diferenciar acento/caixa. Trocar o tipo (receita ↔ despesa) só sem
  nenhum uso; excluir de verdade só categoria própria, sem uso e sem
  subcategorias — com uso, o caminho é **arquivar**: some dos
  seletores, continua nos relatórios e no histórico, e dá para
  reativar. Categoria do catálogo do Fluxo nunca é excluída (o app a
  traria de volta); arquivar é o jeito de sumir com ela. Arquivar
  depende da migration `20261215210000` (`archived_at`); sem ela
  aplicada, só o arquivar fica desativado com aviso — criar, renomear,
  cor, trocar tipo sem uso e excluir sem uso já funcionam. Backup
  exporta/restaura cor e arquivada, com dedupe por nome normalizado +
  tipo; backup antigo continua restaurável.
- **PWA no celular**: o Fluxo instala como aplicativo (manifest +
  ícones 192/512/maskable na identidade do app). No Android/Chrome,
  use o botão **Instalar no celular** quando ele aparecer (ou o menu
  ⋮ → Instalar aplicativo); no iPhone/iPad, no Safari, **Compartilhar
  → Adicionar à Tela de Início**. O convite dispensado não insiste
  (só volta depois de 30 dias) e em Configurações → Instalar o Fluxo
  ficam as instruções. O service worker guarda **só o casco** do app
  (HTML/JS/CSS/ícones): navegação é rede-primeiro e versão nova avisa
  "nova versão disponível" para atualizar com um toque — nunca prende
  em versão velha. **Nunca** cacheia resposta do Supabase nem dado
  financeiro. Limite honesto: offline o app abre, mas os dados vivem
  no Supabase e precisam de internet para carregar e salvar; a tela
  avisa e nada é fingido como salvo offline.
- Contas, cartões e recorrências (mensais/anuais) que **geram
  lançamentos a vencer**: ao abrir o app (e pelo botão “Gerar agora” em
  Configurações), cada vencimento até hoje vira um lançamento pendente,
  sem duplicar (chave estável por ocorrência) e sem contar como pago.
  A visão geral mostra o bloco **Vencimentos** (atrasados, vence hoje,
  próximos 7 dias) só quando há pendência, com marcar pago/recebido em
  um clique; os totais do mês separam realizado de a vencer. Alertas só
  dentro do app (sem push/e-mail). Depende da migration
  `20261211140000` (status + source `recurring`); sem ela aplicada, a
  geração não roda e a tela avisa.
- Documentos: upload privado (PDF e outros), leitura/análise do documento,
  conferência antes de importar lançamentos e sincronização com o Drive.
  O leitor de PDF só é baixado quando um documento é aberto para análise.
- **E-mail (Gmail/Outlook) somente leitura** em Configurações: busca
  faturas/boletos/contas com anexo e traz para Documentos aguardando
  revisão, sem duplicar e sem alterar a caixa postal. Token cifrado no
  servidor, inacessível ao cliente. Aguarda a configuração do dono
  (migration + apps OAuth + secrets, custo zero) — passo a passo em
  `docs/EMAIL_DOCUMENTOS.md`; sem configurar, a tela avisa.
- Backup e restauração (Configurações): exportar backup completo em JSON
  (contas, categorias, cartões, recorrentes, lançamentos, apelidos e
  metadados de documentos — **os arquivos dos documentos não entram**;
  parcelas, pagamentos de fatura, pernas de transferência e
  fechamento/vencimento viajam e restaurar de novo não duplica),
  exportar lançamentos em CSV para planilha e importar um backup do Fluxo
  mesclando sem apagar e sem duplicar o que já existe, com resumo antes de
  confirmar. O arquivo de backup contém dados financeiros: guarde em local
  seguro.
- Importação de extrato OFX/CSV (Lançamentos → Importar OFX/CSV):
  arquivo do banco (OFX 1.x/2.x ou CSV com cabeçalho de
  data/descrição/valor, ou débito/crédito separados; até 5 MB e 5.000
  movimentações) com **prévia antes de gravar** — conta destino
  obrigatória, checkbox por linha, categoria editável (sugerida pelo
  histórico com a mesma descrição) e descrição de exibição pelo apelido
  conhecido. Duplicados são detectados por FITID/`external_key` e por
  conteúdo com contagem, vêm desmarcados e reimportar o mesmo arquivo
  não duplica; nada existente é apagado ou sobrescrito. Sem migration:
  `flux_transactions` já tinha `external_key`, `source` (`ofx`/`csv`) e
  categoria opcional.
- Keep-alive diário (`.github/workflows/supabase-keepalive.yml`, 09:17 de
  Brasília): leituras mínimas na API para o projeto Free não ser pausado
  por inatividade. Custo zero; não é garantia oficial do Supabase — só o
  plano pago garante não pausar.

## Desenvolvimento

```bash
npm ci
npm run dev
```

Copie `.env.example` para `.env` e preencha a URL e a chave publicável do
Supabase. No GitHub Pages, esses valores vêm dos segredos do repositório
(`VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`).

## Testes

```bash
npm test        # testes unitários (node:test) + build de produção
npm run test:db # checagem local das migrations flux_* (RLS/políticas), sem rede
```

## Pendências conhecidas

- Integração com Gmail/Outlook para buscar documentos: código pronto
  (somente leitura, em Configurações → E-mail), aguardando a configuração
  do dono — migration, apps OAuth e secrets, custo zero. Passo a passo em
  `docs/EMAIL_DOCUMENTOS.md`. Sem configurar, a tela diz "aguardando
  configuração" e nada é fingido como conectado.
- `pdfjs-dist` está na linha 4.x; a atualização para a 6.x é uma PR
  separada, com teste de documento real.
- A tabela de apelidos `flux_document_aliases` **já existia em produção**
  (verificado somente leitura em 11/12/2026, vazia e com RLS), mas com
  schema diferente do que o app assumia (`alias`/`alias_normalized`/
  `canonical_name`, sem `raw_description`): salvar apelido estava
  quebrado em produção. A fase 2 alinhou o app ao schema real
  (mapeamento em `src/aliases.ts`), então o apelido volta a funcionar
  com o merge, sem precisar de migration. A migration
  `20261211120000_flux_document_aliases.sql` registra esse schema de
  forma idempotente e fecha o acesso de `anon`. Na aplicação
  (11/12/2026), a tabela havia sido recriada entre a verificação
  (10:43 BRT) e a aplicação (~10:58 BRT), por origem desconhecida, no
  schema antigo e vazia; com aprovação do dono ela foi substituída
  pelo schema aprovado, e a migration corretiva
  `20261211130000_flux_document_aliases_substituicao.sql` registra a
  substituição com trava: só dropa/recria tabela vazia no schema
  antigo, aborta se houver linhas. A checagem `test:db` exige a
  tabela e essa trava nas migrations.
- Edge functions: a fase 2 limitou tamanhos/tipos aceitos e parou de expor
  detalhe interno de erro nas respostas — **vale após o deploy das funções**.
  Registrado sem correção: não há limite de análises por usuário (custo de
  IA/Drive), a biblioteca `xlsx@0.18.5` é antiga e a função legada
  `analyze-receipt` ainda exige vínculo familiar do sistema de outubro.
- Os documentos em `docs/` de outubro de 2026 descrevem o sistema familiar
  anterior. O schema antigo continua no banco, mas o app atual não o usa;
  vale o código em `src/` e este README. Veja `docs/PROGRESSO.md`.

O Open Finance não faz parte do plano atual, para manter o projeto gratuito.
