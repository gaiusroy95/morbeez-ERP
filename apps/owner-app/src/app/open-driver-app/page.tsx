'use client';

import Link from 'next/link';
import { AuthHero } from '@/components/auth/AuthHero';
import { LanguageSwitch } from '@/components/layout/LanguageSwitch';
import { useT } from '@/lib/i18n';

/**
 * Where "Open the driver screens" goes. Inside the Morbeez phone app this
 * address never loads: the app catches it and opens its driver screens
 * (apps/driver-app OwnerActivity). An older app, or a browser, shows this.
 */
export default function OpenDriverAppPage() {
  const t = useT();
  return (
    <main className="login-page">
      <AuthHero />
      <div className="login-side">
        <div className="login-lang">
          <LanguageSwitch />
        </div>
        <div className="login-card">
          <div>
            <h1 className="page-title">{t('Drivers sign in under Driver')}</h1>
            <p className="page-subtitle">
              {t('Go back to the first screen of the Morbeez app, choose Driver, and sign in with the same mobile number and password.')}
            </p>
          </div>
          <Link className="button button-ghost" href="/login">
            {t('Sign in to the owner app')}
          </Link>
        </div>
      </div>
    </main>
  );
}
