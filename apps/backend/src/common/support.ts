/**
 * The Morbeez support team (SUPPORT_LOGINS): sign-ins that are never held to
 * a business's free trial or subscription, and that the app shows as Morbeez
 * support. Matched exactly — an E.164 number or an email, case and spaces
 * aside — so only the listed sign-ins qualify.
 */
const normalise = (login: string) => login.replace(/\s+/g, '').toLowerCase();

export function isSupportLogin(login: string | undefined | null, configured: string): boolean {
  if (!login) return false;
  const mine = normalise(login);
  return configured
    .split(',')
    .map(normalise)
    .some((listed) => listed !== '' && listed === mine);
}
