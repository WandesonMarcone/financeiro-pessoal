// Recuperação de senha: lógica pura (sem Supabase, sem DOM).
//
// O link do e-mail volta para a URL completa do app (origem + base do
// GitHub Pages, ex.: https://wandesonmarcone.github.io/financeiro-pessoal/).
// Sem a base, o retorno caía na raiz do domínio, fora do app, e a tela
// de definir nova senha nunca aparecia.

/** URL completa do app a partir da origem e da base do build. */
export function appUrl(origin: string, base: string | undefined): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  let path = (base ?? '/').trim();
  if (!path.startsWith('/')) path = `/${path}`;
  if (!path.endsWith('/')) path = `${path}/`;
  return `${cleanOrigin}${path}`;
}

function paramsFrom(hash: string, search: string): URLSearchParams {
  const params = new URLSearchParams(search.replace(/^\?/, ''));
  for (const [key, value] of new URLSearchParams(hash.replace(/^#/, ''))) {
    if (!params.has(key)) params.set(key, value);
  }
  return params;
}

/** O retorno do link de recuperação traz type=recovery (hash ou query). */
export function isRecoveryReturn(hash: string, search: string): boolean {
  return paramsFrom(hash, search).get('type') === 'recovery';
}

/**
 * Erro vindo no retorno do link (expirado/inválido), em mensagem honesta.
 * Retorna null quando não há erro na URL.
 */
export function recoveryErrorMessage(hash: string, search: string): string | null {
  const params = paramsFrom(hash, search);
  const code = params.get('error_code') ?? params.get('error');
  if (!code) return null;
  if (code === 'otp_expired' || code === 'access_denied') {
    return 'Esse link de recuperação expirou ou já foi usado. Toque em "Esqueci minha senha" para receber um novo.';
  }
  const description = params.get('error_description');
  return description
    ? `Não foi possível usar o link de recuperação: ${description.replace(/\+/g, ' ')}`
    : 'Não foi possível usar o link de recuperação. Toque em "Esqueci minha senha" para receber um novo.';
}

/** Valida a nova senha; retorna a mensagem de erro ou null se estiver ok. */
export function validateNewPassword(password: string, confirmation: string): string | null {
  if (password.length < 8) return 'A nova senha precisa ter pelo menos 8 caracteres.';
  if (password !== confirmation) return 'A confirmação não bate com a nova senha.';
  return null;
}
