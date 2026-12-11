'use client';

import { useEffect, useState } from 'react';
import { AuthHero } from '@/components/auth/AuthHero';
import { LanguageSwitch } from '@/components/layout/LanguageSwitch';
import type { Session } from '@/lib/hooks/use-tenant';
import { displayLogin } from '@/lib/phone';
import { useT } from '@/lib/i18n';

/**
 * The path the Morbeez phone app's owner mode catches to switch to its
 * driver screens (apps/driver-app OwnerActivity). In a browser it's a plain
 * page saying where a driver signs in.
 */
export const OPEN_DRIVER_APP_PATH = '/open-driver-app';

/**
 * A sign-in that is only a driver's: the owner web app has nothing for it
 * (the client, 11 Dec 2026 — a driver signed in under Owner and saw "Your
 * role doesn't include the dashboard"). A person with any other role, an
 * owner who also drives included, gets the owner app as before.
 */
export function isDriverOnly(session: Session | undefined): boolean {
  return !!session && session.roles.length > 0 && session.roles.every((role) => role === 'Driver');
}

/** Inside the Morbeez phone app (its WebView adds this to the user agent). */
function inMorbeezApp(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('MorbeezApp/');
}

/**
 * Instead of the owner app, for a driver's sign-in: in the phone app, one
 * tap signs this page out and opens the driver screens; in a browser, it
 * says to use the Morbeez app and choose Driver.
 */
export function DriverSignIn({ session }: { session: Session }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [inApp, setInApp] = useState(false);
  useEffect(() => setInApp(inMorbeezApp()), []);

  async function leave(to: string) {
    setBusy(true);
    // Signed out here first, so Owner on this phone asks for the owner's sign-in next time.
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.assign(to);
  }

  return (
    <main className="login-page">
      <AuthHero />
      <div className="login-side">
        <div className="login-lang">
          <LanguageSwitch />
        </div>
        <div className="login-card" data-testid="driver-sign-in">
          <div>
            <h1 className="page-title">{t('This is a driver’s sign-in')}</h1>
            <p className="page-subtitle">
              {t('{login} is a driver. Drivers use the driver screens of the Morbeez app — trips, deliveries and collections — not the owner app.', {
                login: displayLogin(session.login),
              })}
            </p>
          </div>
          {inApp ? (
            <button type="button" className="button button-primary" disabled={busy} onClick={() => void leave(OPEN_DRIVER_APP_PATH)}>
              {t('Open the driver screens')}
            </button>
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              {t('Open the Morbeez app on the phone, choose Driver, and sign in with the same mobile number and password.')}
            </p>
          )}
          <button type="button" className="button button-ghost" disabled={busy} onClick={() => void leave('/login')}>
            {t('Sign in as someone else')}
          </button>
        </div>
      </div>
    </main>
  );
}
