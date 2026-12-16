# E-mail (Gmail/Outlook) para buscar documentos

Integração **somente leitura** que busca faturas, boletos e contas com
anexo PDF/imagem na sua caixa postal e traz para **Documentos**,
aguardando sua revisão — igual a um upload manual. Nada vira
lançamento sem sua confirmação, e o Fluxo **não apaga, não marca como
lido e não altera** sua caixa postal.

Enquanto a configuração abaixo não for feita, a tela mostra
"aguardando configuração" com o que falta. Nada é fingido como
conectado.

## Como funciona

- **Configurações → E-mail**: conectar Gmail e/ou Outlook, termos de
  busca editáveis (padrão: fatura, boleto, conta, vencimento, extrato,
  comprovante, nota fiscal, cobrança), janela de 7–90 dias (padrão
  30) e botão **Buscar agora**.
- Cada busca examina até 50 mensagens e importa até 20 anexos
  (PDF/JPEG/PNG/WebP de até 10 MB cada, 50 MB no total). Anexo já
  importado **não duplica** (dedupe por provedor + mensagem + anexo, e
  também pelo conteúdo do arquivo). E-mail sem anexo não é importado.
- O anexo vai para o mesmo bucket privado dos uploads
  (`flux-financial-documents`) e o documento nasce **pendente** em
  Documentos, com remetente, assunto e data — o mesmo fluxo de
  análise/revisão de sempre.
- Escopos pedidos: Gmail `gmail.readonly`; Microsoft `Mail.Read` +
  `offline_access` (+ `openid`/`email` só para identificar a conta).
- O **refresh token** fica cifrado (AES-GCM) numa tabela que o cliente
  não consegue ler (`flux_email_tokens`, sem políticas; só a edge
  function, via service role). A tela vê só provedor, e-mail mascarado,
  status e última busca. Client ID/secret vivem só nos secrets da
  função — nunca no repositório nem no navegador.
- Desconectar apaga o token daqui e revoga no Google. A Microsoft não
  oferece revogação simples por API: para revogar lá também, use
  account.microsoft.com → Privacidade → Aplicativos e serviços.
- Se a autorização expirar, a tela mostra **Precisa reconectar** em
  vez de falhar em silêncio.
- Backup: conexões e tokens **nunca** entram no backup; documento de
  e-mail segue a regra atual (só metadados, sem ids da caixa postal).

## O que você precisa fazer para ligar (custo zero)

Pré-requisitos: merge desta PR. Depois, nesta ordem:

### 1. Aplicar a migration no Supabase

No painel do projeto **Financeiro Pessoal** → SQL Editor, execute
`supabase/migrations/20261216100000_flux_email_documentos.sql`.
Ela não apaga dados: cria as tabelas de token/state (inacessíveis ao
cliente), ajusta a tabela de conexões e adiciona o dedupe de
documentos.

### 2. Gerar a chave de cifragem dos tokens

Num terminal seu (não cole em chat nem no repositório):

```bash
openssl rand -base64 32
```

Guarde o valor: ele vira o secret `EMAIL_TOKEN_ENCRYPTION_KEY` no
passo 5. Se perder/trocar essa chave, os tokens guardados não abrem
mais e é só reconectar as contas — nenhum documento se perde.

### 3. Criar o app do Google (Gmail)

1. [Google Cloud Console](https://console.cloud.google.com/) → crie um
   projeto (ex.: "Fluxo pessoal"). Plano gratuito, sem cartão.
2. **APIs e serviços → Biblioteca** → ative a **Gmail API**.
3. **APIs e serviços → Tela de consentimento OAuth**: tipo **Externo**,
   nome do app "Fluxo", seu e-mail de suporte. Em escopos, adicione
   `https://www.googleapis.com/auth/gmail.readonly`.
4. **Publique o app** (botão "Publicar aplicativo", status *Em
   produção*). Importante: em modo *Teste*, o Google faz o refresh
   token expirar em **7 dias** e você teria que reconectar toda
   semana. Publicado sem verificação, o app é só seu (limite de 100
   usuários) e o Google mostra uma **tela de aviso** ("app não
   verificado" → *Avançado* → *Acessar Fluxo*) na hora de conectar.
   Isso é esperado para uso pessoal; verificação oficial é processo
   de empresa e não é necessária aqui.
5. **APIs e serviços → Credenciais → Criar credenciais → ID do cliente
   OAuth → Aplicativo da Web**. Em **URIs de redirecionamento
   autorizados**, cadastre exatamente:

   ```text
   https://ucxgyfxyiahtqdsmkkhi.supabase.co/functions/v1/email-documents/callback
   ```

6. Guarde o **Client ID** e o **Client secret** gerados.

### 4. Criar o app da Microsoft (Outlook)

1. [Microsoft Entra admin center](https://entra.microsoft.com/) (ou
   portal.azure.com) → **Registros de aplicativo → Novo registro**.
   Nome "Fluxo". Tipos de conta: **Contas em qualquer diretório
   organizacional e contas pessoais da Microsoft** (para Outlook.com
   pessoal funcionar).
2. **URI de redirecionamento**: plataforma **Web**, exatamente a mesma
   URI do passo 3.5.
3. **Certificados e segredos → Novo segredo do cliente**: guarde o
   **valor** do segredo (ele só aparece uma vez) e anote a validade
   (máx. 24 meses — quando vencer, gere outro e atualize o secret).
4. **Permissões de API → Adicionar → Microsoft Graph → Permissões
   delegadas**: `Mail.Read`. (Não precisa de consentimento de
   administrador para conta pessoal.)
5. Guarde o **ID do aplicativo (cliente)** da página Visão geral.

### 5. Secrets e deploy da edge function no Supabase

Painel do projeto → **Edge Functions → Secrets** (ou via CLI
`supabase secrets set`), cadastre:

| Secret | Valor |
| --- | --- |
| `GOOGLE_OAUTH_CLIENT_ID` | Client ID do passo 3 |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Client secret do passo 3 |
| `MICROSOFT_OAUTH_CLIENT_ID` | ID do aplicativo do passo 4 |
| `MICROSOFT_OAUTH_CLIENT_SECRET` | Valor do segredo do passo 4 |
| `EMAIL_TOKEN_ENCRYPTION_KEY` | Chave do passo 2 |

Opcionais: `MICROSOFT_OAUTH_TENANT_ID` (padrão `common`) e
`EMAIL_APP_URL` (padrão: o endereço do Fluxo no GitHub Pages).

Depois publique a função `supabase/functions/email-documents/index.ts`
com **Verify JWT desligado** (o callback do provedor não traz JWT; as
outras ações conferem o login dentro da função):

```bash
supabase functions deploy email-documents --no-verify-jwt
```

Ou pelo painel: Edge Functions → Deploy a new function → nome
`email-documents`, cole o arquivo e desligue "Verify JWT".

Você pode ligar só um provedor: sem os secrets do outro, ele continua
"aguardando configuração" e o configurado funciona.

### 6. Conectar e testar

1. Fluxo → **Configurações → E-mail** → **Conectar** no provedor.
2. Autorize na tela do Google/Microsoft (no Google, passe pela tela
   de aviso do app não verificado).
3. De volta ao Fluxo, toque em **Buscar agora** e confira os
   documentos novos em **Documentos**, pendentes de revisão.
4. Busque de novo: nada deve duplicar.

## Limites do plano gratuito

- **Google Cloud/Gmail API**: gratuito; cota diária generosa para uso
  pessoal (a busca manual usa uma fração). App não verificado: até
  100 usuários e tela de aviso — suficiente para uso próprio.
- **Microsoft Graph**: gratuito; limites de requisições por minuto
  bem acima de uma busca manual.
- **Supabase Free**: a função roda nas invocações gratuitas do plano;
  os anexos ocupam o Storage gratuito (1 GB) junto dos uploads — por
  isso o teto de 10 MB por anexo e 20 por rodada.
- Nenhum custo novo é criado por esta integração.

## Busca automática (desenho futuro, não ligado)

Hoje a busca é manual. Para automatizar depois, sem custo: um
agendador gratuito (ex.: cron-job.org, como os outros jobs) chamando
a mesma função uma vez por dia com um secret próprio de cron, ou
`pg_cron` + `pg_net` no Supabase. Isso exige uma ação nova na função
guardada por esse secret e uma decisão sua — não foi criado agora.

## Problemas comuns

- **"Precisa reconectar"**: token expirado/revogado (ex.: app do
  Google ficou em modo Teste, senha trocada, consentimento removido).
  Toque em Reconectar.
- **Erro de redirect_uri no provedor**: a URI cadastrada precisa ser
  idêntica à do passo 3.5, sem barra no final.
- **Conectou mas não achou nada**: confira termos e janela; só entram
  mensagens com anexo PDF/imagem e algum termo no assunto, remetente,
  resumo ou nome do anexo.
- **Documento duplicado com upload manual**: o dedupe por conteúdo
  impede a segunda cópia; o resumo da busca conta como duplicado.
