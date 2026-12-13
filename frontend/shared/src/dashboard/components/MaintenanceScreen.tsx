import { useTranslation } from 'react-i18next';
import { RefreshCw, Wrench } from 'lucide-react';
import { cn, useAppConfig } from '@ea/shared';

const alkemioLogoUrl = new URL('../assets/alkemio-logo.svg', import.meta.url).href;

/**
 * Shown instead of the sign-in screen while the BFF is in maintenance mode: same card on
 * the same brand background, so it reads as the application's own front page and not as
 * an error. Nothing here calls the API; "try again" reloads the page.
 */
export function MaintenanceScreen() {
  const { t } = useTranslation();
  const { Logo } = useAppConfig();

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-primary px-6 py-12">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-32 -top-32 h-[28rem] w-[28rem] rounded-full bg-[#09bcd4]/25 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-40 -left-24 h-[28rem] w-[28rem] rounded-full bg-[#09bcd4]/15 blur-3xl"
      />

      <main
        className="relative w-full max-w-lg rounded-2xl bg-card px-10 pt-10 pb-3 text-center shadow-2xl sm:px-12 sm:pt-12"
        data-testid="maintenance-screen"
      >
        <div className="flex items-center justify-center">
          <Logo className="h-10 w-auto max-w-full" title={t('app.title')} />
        </div>

        <h1 className="mt-8 text-2xl font-semibold leading-snug tracking-tight text-foreground sm:text-[1.75rem]">
          {t('app.title')}
        </h1>

        <div className="my-8 h-px w-full bg-border" />

        <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-primary/10 text-primary">
          <Wrench className="h-7 w-7" aria-hidden />
        </span>
        <h2 className="mt-5 text-xl font-semibold text-foreground">
          {t('maintenance.heading', { defaultValue: 'We are carrying out maintenance' })}
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          {t('maintenance.body', {
            defaultValue:
              'Alkemio has moved to a new version and this application is being connected to it. ' +
              'It is temporarily unavailable. Your data is safe and nothing has been lost.',
          })}
        </p>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          {t('maintenance.back', { defaultValue: 'We expect to be back soon. Thank you for your patience.' })}
        </p>

        <button
          type="button"
          onClick={() => window.location.reload()}
          className={cn(
            'mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-primary/40 bg-card px-4',
            'text-sm font-semibold text-primary hover:bg-primary/10',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          )}
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          {t('maintenance.retry', { defaultValue: 'Try again' })}
        </button>

        <div className="mt-8 flex items-center justify-center gap-2 border-t border-border pt-2">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">
            {t('login.poweredBy', { defaultValue: 'Powered by' })}
          </span>
          <img src={alkemioLogoUrl} alt="Alkemio" style={{ height: 16, width: 'auto' }} className="shrink-0" />
        </div>
      </main>
    </div>
  );
}
