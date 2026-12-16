# Senhas de documentos (PDF protegido)

A maioria das faturas e contas em PDF vem protegida por senha — em
geral o CPF do titular. No Fluxo, a senha é cadastrada **uma vez por
tipo de documento** (Configurações → **Senhas de documentos**) e o
sistema abre o PDF sozinho na análise, seja upload manual ou anexo
vindo do Gmail/Outlook.

## Como funciona

1. Em **Configurações → Senhas de documentos**, cadastre o tipo
   (ex.: "Fatura cartão", "Conta de luz", "Boleto") e a senha que abre
   o PDF. Cadastrar de novo com o mesmo tipo substitui a senha.
2. Na tela fica só o tipo + **Salva**. O valor nunca é mostrado de
   novo, não entra no backup e pode ser excluído quando quiser.
3. Quando um PDF protegido é analisado, o desbloqueio acontece **no
   servidor** (edge function `document-passwords`): ela tenta as
   senhas salvas — primeiro a do tipo correspondente ao documento —
   e devolve só o texto/imagens extraídos para a análise. A senha
   nunca volta para o app.
4. Se a senha salva parece um CPF (11 dígitos), também são tentados
   os formatos que bancos e concessionárias usam: só dígitos, CPF
   formatado, primeiros 5 dígitos e primeiros 3 dígitos. A senha
   exatamente como digitada é sempre tentada primeiro.
5. Se nenhuma senha abrir, o documento fica **pendente** com o aviso
   "PDF protegido — cadastre a senha em Configurações → Senhas de
   documentos e reanalise". Nada vira lançamento sem revisão.

Limites: até 20 senhas salvas, até 30 tentativas por desbloqueio,
PDF de até 20 MB e leitura das 3 primeiras páginas (mesmos tetos da
análise atual).

## Segurança

- A senha fica **cifrada (AES-GCM)** na tabela
  `flux_document_passwords`, que tem RLS ligado e **nenhuma política**
  para `anon`/`authenticated` (revoke total): só a service role da
  edge function acessa, igual aos tokens de e-mail
  (`flux_email_tokens`). Mesmo um vazamento do banco não entrega
  senha utilizável sem a chave de cifragem.
- A chave é o secret **`EMAIL_TOKEN_ENCRYPTION_KEY`** (base64 de 32
  bytes), já cadastrado para os tokens de e-mail — reusado de
  propósito para não exigir secret novo. O nome é histórico; trocar
  essa chave um dia invalida tokens de e-mail **e** senhas salvas
  (seria preciso reconectar o e-mail e recadastrar as senhas).
- A senha nunca aparece em log, mensagem de erro, backup ou resposta
  da função. As ações `list`/`save` devolvem só rótulo e datas.
- Todas as ações exigem o JWT do usuário, conferido dentro da
  função; o desbloqueio só lê documento do próprio usuário.

## Ligar no Supabase (uma vez)

1. Aplicar a migration
   `supabase/migrations/20261216180000_flux_document_passwords.sql`
   (SQL Editor do painel ou `supabase db push`). Ela é idempotente e
   não apaga dados.
2. Publicar a edge function:

   ```bash
   supabase functions deploy document-passwords
   ```

   Verify JWT pode ficar **ligado** (nenhuma ação é pública; diferente
   da `email-documents`, que tem callback do provedor).
3. Conferir que o secret `EMAIL_TOKEN_ENCRYPTION_KEY` existe
   (Settings → Edge Functions → Secrets). Ele já foi cadastrado para
   a integração de e-mail; nenhum secret novo é necessário.

Sem a migration ou sem o deploy, a seção mostra "aguardando
configuração" e PDF protegido continua pendente com aviso — nada é
fingido como aberto.

## Biblioteca de PDF no servidor

O desbloqueio usa **mupdf** (`npm:mupdf@1.28.6`, wasm) dentro da edge
function: `needsPassword()` + `authenticatePassword()`, extração de
texto e renderização das páginas em JPEG quando o PDF não traz texto
(mesmo formato que `analyze-document` já aceita). O teste
`tests/document-passwords.test.mjs` gera um PDF protegido localmente
(senha de teste) e prova abrir/extrair com as variantes — nenhum PDF
real é usado em teste.

Risco conhecido: o wasm do mupdf tem ~10 MB; se o deploy da função
recusar pelo tamanho do bundle, a alternativa é extrair só o texto
com pdfjs no servidor (sem imagem de página para PDF escaneado).
