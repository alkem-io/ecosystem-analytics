import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ArrowUpRight, Check, CircleHelp, Loader2, X } from 'lucide-react';
import type { RegistrationCheck, RegistrationPreflight, RegistrationResult } from '@server/types/admin.js';
import { cn } from '../../lib/cn.js';
import { AdminApiError, adminApi } from '../api.js';
import { Modal } from './Modal.js';

/**
 * "Initiatief registreren": creates a new Space on Alkemio, on the host account of the
 * other Groei initiatives, with the manager's own sign-in.
 *
 * Three moments in one window. First the checks — may you, and has the account room —
 * so nobody fills in a form that cannot be sent. Then the form: a name and, if wanted, a
 * line, a description and keywords. Then what happened, step by step: the Space exists
 * as soon as it is created, so a later refusal (classifications, "inactive") is shown as
 * a warning to act on, never as a failure of the whole.
 */

const ghostBtn =
  'inline-flex h-9 items-center rounded-lg border border-border bg-card px-3.5 text-sm font-medium text-foreground hover:bg-muted max-lg:h-11';
const primaryBtn =
  'inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50 max-lg:h-11';
const field =
  'mt-1 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary';

type Tone = 'ok' | 'no' | 'warn';
const toneOf = (c: RegistrationCheck): Tone => (c === 'ok' ? 'ok' : c === 'no' ? 'no' : 'warn');

function CheckRow({ tone, title, children, testId }: { tone: Tone; title: string; children?: ReactNode; testId?: string }) {
  const Icon = tone === 'ok' ? Check : tone === 'no' ? X : CircleHelp;
  return (
    <li className="flex items-start gap-3 px-3.5 py-3" data-testid={testId} data-tone={tone}>
      <span
        className={cn(
          'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
          tone === 'ok' && 'bg-emerald-100 text-emerald-700',
          tone === 'no' && 'bg-destructive/15 text-destructive',
          tone === 'warn' && 'bg-amber-100 text-amber-700',
        )}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{title}</span>
        {children && <span className="mt-0.5 block text-[13px] text-muted-foreground">{children}</span>}
      </span>
    </li>
  );
}

export function RegisterDialog({ onClose, onRegistered }: { onClose: () => void; onRegistered: () => void }) {
  const { t } = useTranslation();
  const [checks, setChecks] = useState<RegistrationPreflight | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RegistrationResult | null>(null);

  useEffect(() => {
    let live = true;
    setChecks(null);
    setCheckFailed(false);
    adminApi
      .registration()
      .then((p) => live && setChecks(p))
      .catch(() => live && setCheckFailed(true));
    return () => {
      live = false;
    };
  }, [attempt]);

  const nameOk = name.trim().length >= 3;
  const submit = () => {
    if (!nameOk || saving) return;
    setSaving(true);
    setError(null);
    adminApi
      .register({
        displayName: name.trim(),
        tagline: tagline.trim() || undefined,
        description: description.trim() || undefined,
        tags: tags.split(',').map((s) => s.trim()).filter(Boolean),
      })
      .then((r) => {
        setResult(r);
        onRegistered();
      })
      .catch((err: unknown) => {
        const code = err instanceof AdminApiError ? err.body.error : null;
        setError(
          code === 'NOT_PERMITTED'
            ? t('admin.register.errNotPermitted', { defaultValue: 'Alkemio staat je niet toe om in dit account een Space aan te maken.' })
            : code === 'NO_ENTITLEMENT'
              ? t('admin.register.errNoEntitlement', { defaultValue: 'Het account heeft geen ruimte meer voor een nieuwe Space.' })
              : code === 'NAME_REQUIRED' || code === 'INVALID_REQUEST'
                ? t('admin.register.errInvalid', { defaultValue: 'Controleer de velden: de naam heeft minstens 3 tekens.' })
                : t('admin.register.errFailed', { defaultValue: 'Het aanmaken is niet gelukt. Er is niets aangemaakt; probeer het opnieuw.' }) +
                  (err instanceof AdminApiError && typeof err.body.message === 'string' ? ` (${err.body.message})` : ''),
        );
      })
      .finally(() => setSaving(false));
  };

  const missing = checks?.classifications.filter((c) => !c.available) ?? [];
  const title = t('admin.register.title', { defaultValue: 'Initiatief registreren' });

  // ── 3. What happened ──────────────────────────────────────────────────────────────
  if (result) {
    const notAdded = result.classifications.filter((c) => !c.added);
    return (
      <Modal
        title={t('admin.register.doneTitle', { defaultValue: 'Initiatief geregistreerd' })}
        subtitle={result.space.displayName}
        onClose={onClose}
        testId="register-result"
        footer={
          <>
            <span />
            <span className="flex gap-2">
              {result.space.url && (
                <a href={result.space.url} target="_blank" rel="noreferrer" className={ghostBtn}>
                  {t('admin.register.open', { defaultValue: 'Openen op Alkemio' })}
                  <ArrowUpRight className="ml-1.5 h-4 w-4" aria-hidden />
                </a>
              )}
              <button type="button" onClick={onClose} className={primaryBtn} autoFocus>
                {t('admin.register.close', { defaultValue: 'Klaar' })}
              </button>
            </span>
          </>
        }
      >
        <ul className="divide-y divide-border rounded-lg border border-border">
          <CheckRow tone="ok" title={t('admin.register.stepCreated', { defaultValue: 'De Space is aangemaakt op Alkemio' })} />
          <CheckRow
            tone={notAdded.length ? 'warn' : 'ok'}
            testId="register-result-classifications"
            title={
              notAdded.length
                ? t('admin.register.stepClassPartial', { defaultValue: 'Niet alle classificaties zijn toegevoegd' })
                : t('admin.register.stepClass', { defaultValue: 'De classificaties zijn toegevoegd' })
            }
          >
            {notAdded.length
              ? t('admin.register.stepClassMissing', { defaultValue: 'Ontbreekt: {{labels}}. Voeg deze op Alkemio toe aan de Space.', labels: notAdded.map((c) => c.label).join(', ') })
              : result.classifications.map((c) => c.label).join(', ')}
          </CheckRow>
          <CheckRow
            tone={result.inactive ? 'ok' : 'warn'}
            testId="register-result-inactive"
            title={
              result.inactive
                ? t('admin.register.stepInactive', { defaultValue: 'De Space staat op inactief' })
                : t('admin.register.stepNotInactive', { defaultValue: 'De Space staat NIET op inactief' })
            }
          >
            {!result.inactive &&
              t('admin.register.stepNotInactiveHint', {
                defaultValue: 'Alleen een platformbeheerder van Alkemio kan een Space op inactief zetten. De Space is nu actief: vraag een platformbeheerder om dit aan te passen.',
              })}
          </CheckRow>
          <CheckRow
            tone={result.included ? 'ok' : 'warn'}
            title={
              result.included
                ? t('admin.register.stepIncluded', { defaultValue: 'Toegevoegd aan de monitor, nog niet zichtbaar' })
                : t('admin.register.stepNotIncluded', { defaultValue: 'Niet toegevoegd aan de monitor' })
            }
          >
            {result.included
              ? t('admin.register.stepIncludedHint', { defaultValue: 'Zet "Zichtbaar" aan in de tabel zodra het initiatief in de monitor mag verschijnen.' })
              : t('admin.register.stepNotIncludedHint', { defaultValue: 'Voeg de Space toe met "Space toevoegen".' })}
          </CheckRow>
        </ul>
      </Modal>
    );
  }

  const ready = checks?.canRegister === true;
  return (
    <Modal
      title={title}
      subtitle={t('admin.register.subtitle', { defaultValue: 'Maakt een nieuwe Space aan op Alkemio, in hetzelfde account als de andere Groei-initiatieven.' })}
      onClose={onClose}
      busy={saving}
      testId="register-dialog"
      footer={
        <>
          <span role="alert" className="min-w-0 flex-1 text-sm text-destructive">
            {error}
          </span>
          <span className="flex gap-2">
            <button type="button" onClick={onClose} disabled={saving} className={ghostBtn}>
              {ready ? t('admin.classifications.cancel', { defaultValue: 'Cancel' }) : t('admin.included.edit.close', { defaultValue: 'Close' })}
            </button>
            {ready && (
              <button type="button" onClick={submit} disabled={!nameOk || saving} className={primaryBtn} data-testid="register-submit">
                {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                {title}
              </button>
            )}
          </span>
        </>
      }
    >
      {/* ── 1. The checks ─────────────────────────────────────────────────────────── */}
      {!checks && !checkFailed && (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground" data-testid="register-checking">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          {t('admin.register.checking', { defaultValue: 'Controleren of je een initiatief kunt registreren…' })}
        </p>
      )}
      {checkFailed && (
        <div className="py-4 text-sm text-foreground">
          <p>{t('admin.register.checkFailed', { defaultValue: 'De controle is niet gelukt.' })}</p>
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className={cn(ghostBtn, 'mt-3')}>
            {t('admin.register.retry', { defaultValue: 'Opnieuw controleren' })}
          </button>
        </div>
      )}
      {checks && (
        <>
          <ul className="divide-y divide-border rounded-lg border border-border" data-testid="register-checks">
            <CheckRow
              tone={checks.host ? 'ok' : 'no'}
              testId="register-check-host"
              title={
                checks.host
                  ? t('admin.register.host', { defaultValue: 'Account: {{name}}', name: checks.host.displayName || '—' })
                  : t('admin.register.hostMissing', { defaultValue: 'Het hostaccount is niet gevonden' })
              }
            >
              {checks.host
                ? checks.host.source === 'configured'
                  ? t('admin.register.hostConfigured', { defaultValue: 'Het account dat voor nieuwe initiatieven is ingesteld.' })
                  : t('admin.register.hostDerived', { defaultValue: 'Hetzelfde account als de initiatieven die al in de monitor staan.' })
                : checks.hostProblem === 'NOT_READABLE'
                  ? t('admin.register.hostNotReadable', { defaultValue: 'Je kunt het account op Alkemio niet inzien. Vraag een beheerder van de organisatie om toegang.' })
                  : t('admin.register.hostNotFound', { defaultValue: 'Er is geen account gevonden om het initiatief in aan te maken. Laat dit instellen door de beheerder van de monitor.' })}
            </CheckRow>
            {checks.host && (
              <>
                <CheckRow
                  tone={toneOf(checks.rights)}
                  testId="register-check-rights"
                  title={
                    checks.rights === 'ok'
                      ? t('admin.register.rightsOk', { defaultValue: 'Je mag in dit account een Space aanmaken' })
                      : checks.rights === 'no'
                        ? t('admin.register.rightsNo', { defaultValue: 'Je hebt onvoldoende rechten' })
                        : t('admin.register.rightsUnknown', { defaultValue: 'Je rechten konden niet worden vastgesteld' })
                  }
                >
                  {checks.rights === 'no' &&
                    t('admin.register.rightsNoHint', { defaultValue: 'Alleen beheerders van de hostorganisatie kunnen in dit account een Space aanmaken. Vraag hen om die rol, of om het initiatief voor je te registreren.' })}
                  {checks.rights === 'unknown' && t('admin.register.unknownHint', { defaultValue: 'Je kunt het proberen; Alkemio beslist bij het aanmaken.' })}
                </CheckRow>
                <CheckRow
                  tone={toneOf(checks.entitlement.status)}
                  testId="register-check-entitlement"
                  title={
                    checks.entitlement.override
                      ? t('admin.register.roomOverride', { defaultValue: 'Het account zit vol, maar jij kunt er toch een Space bij maken' })
                      : checks.entitlement.status === 'ok'
                      ? t('admin.register.roomOk', { defaultValue: 'Het account heeft ruimte voor een nieuwe Space' })
                      : checks.entitlement.status === 'no'
                        ? t('admin.register.roomNo', { defaultValue: 'Het account heeft geen ruimte meer' })
                        : t('admin.register.roomUnknown', { defaultValue: 'De ruimte in het account kon niet worden vastgesteld' })
                  }
                >
                  {checks.entitlement.limit !== null &&
                    t('admin.register.roomUsage', { defaultValue: '{{usage}} van {{limit}} gratis Spaces in gebruik.', usage: checks.entitlement.usage, limit: checks.entitlement.limit })}{' '}
                  {checks.entitlement.override &&
                    t('admin.register.roomOverrideHint', { defaultValue: 'Als platformbeheerder mag je over de limiet van het account heen.' })}
                  {checks.entitlement.status === 'no' &&
                    t('admin.register.roomNoHint', { defaultValue: 'Het abonnement van het account moet worden uitgebreid voordat er een Space bij kan.' })}
                  {checks.entitlement.status === 'unknown' && t('admin.register.unknownHint', { defaultValue: 'Je kunt het proberen; Alkemio beslist bij het aanmaken.' })}
                </CheckRow>
                <CheckRow
                  tone={missing.length ? 'warn' : 'ok'}
                  testId="register-check-classifications"
                  title={
                    missing.length
                      ? t('admin.register.classMissing', { defaultValue: 'Niet voor elke classificatie is een sjabloon gevonden' })
                      : t('admin.register.classOk', { defaultValue: 'Krijgt dezelfde classificaties als de andere initiatieven' })
                  }
                >
                  {checks.classifications.map((c) => (
                    <span
                      key={c.label}
                      className={cn(
                        'mr-1.5 mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px]',
                        c.available ? 'border-border text-foreground' : 'border-amber-300 bg-amber-50 text-amber-800',
                      )}
                    >
                      {c.available ? <Check className="h-3 w-3" aria-hidden /> : <AlertTriangle className="h-3 w-3" aria-hidden />}
                      {c.label}
                    </span>
                  ))}
                  {missing.length > 0 && (
                    <span className="mt-1.5 block">
                      {checks.pack
                        ? t('admin.register.classMissingHint', { defaultValue: 'Gezocht in "{{pack}}". Wat ontbreekt moet je daarna op Alkemio zelf toevoegen.', pack: checks.pack.displayName })
                        : t('admin.register.classNoPack', { defaultValue: 'Er is geen sjabloonpakket met classificaties gevonden. Die moet je daarna op Alkemio zelf toevoegen.' })}
                    </span>
                  )}
                </CheckRow>
              </>
            )}
          </ul>

          {/* ── 2. The form ───────────────────────────────────────────────────────── */}
          {ready && (
            <form
              className="mt-5 flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <label className="block text-sm font-medium text-foreground">
                {t('admin.register.name', { defaultValue: 'Naam van het initiatief' })}
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  required
                  autoFocus
                  data-testid="register-name"
                  placeholder={t('admin.register.namePh', { defaultValue: 'Bijvoorbeeld: Slimme Stad' })}
                  className={cn(field, 'h-10 max-lg:h-11')}
                />
              </label>
              <label className="block text-sm font-medium text-foreground">
                {t('admin.register.tagline', { defaultValue: 'In één zin' })}{' '}
                <span className="font-normal text-muted-foreground">{t('admin.register.optional', { defaultValue: '(optioneel)' })}</span>
                <input
                  value={tagline}
                  onChange={(e) => setTagline(e.target.value)}
                  maxLength={200}
                  data-testid="register-tagline"
                  placeholder={t('admin.register.taglinePh', { defaultValue: 'Waar gaat het initiatief over?' })}
                  className={cn(field, 'h-10 max-lg:h-11')}
                />
              </label>
              <label className="block text-sm font-medium text-foreground">
                {t('admin.register.description', { defaultValue: 'Beschrijving' })}{' '}
                <span className="font-normal text-muted-foreground">{t('admin.register.optional', { defaultValue: '(optioneel)' })}</span>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={4000}
                  rows={4}
                  data-testid="register-description"
                  placeholder={t('admin.register.descriptionPh', { defaultValue: 'Doel, aanpak en wie er meedoen. Dit kan later op Alkemio worden aangevuld.' })}
                  className={cn(field, 'py-2')}
                />
              </label>
              <label className="block text-sm font-medium text-foreground">
                {t('admin.register.tags', { defaultValue: 'Trefwoorden' })}{' '}
                <span className="font-normal text-muted-foreground">{t('admin.register.optional', { defaultValue: '(optioneel)' })}</span>
                <input
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  data-testid="register-tags"
                  placeholder={t('admin.register.tagsPh', { defaultValue: 'Gescheiden door komma’s' })}
                  className={cn(field, 'h-10 max-lg:h-11')}
                />
              </label>
              <p className="rounded-lg bg-muted px-3 py-2.5 text-[13px] text-muted-foreground">
                {t('admin.register.after', {
                  defaultValue:
                    'Het initiatief begint als inactief en is nog niet zichtbaar in de monitor. Fase, NDS-prioriteit en de andere classificaties vul je daarna in met het potlood in de tabel.',
                })}
              </p>
            </form>
          )}
        </>
      )}
    </Modal>
  );
}
