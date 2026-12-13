import { useEffect, useState } from 'react';

/** What the public `/api/features` says about whether the application can be used now. */
export interface ServiceStatus {
  /** `true` until the first answer arrives. */
  loading: boolean;
  /** The BFF is in maintenance mode (`MAINTENANCE_MODE`): nothing works, show the notice. */
  maintenance: boolean;
  /**
   * Alkemio would accept a sign-in started here. `false` when the issuer cannot be
   * reached or does not know this application: the sign-in button must be disabled and
   * the maintenance notice shown, or the person lands on the issuer's bare error page.
   */
  signInAvailable: boolean;
  /** The Alkemio environment this deployment talks to. */
  alkemioServerUrl: string | null;
}

interface Features {
  maintenance?: boolean;
  signIn?: { available?: boolean };
  alkemioServerUrl?: string;
}

/**
 * Reads the service status once per mount. A failed lookup, or an older BFF that does
 * not report these fields, counts as "all fine" — a hiccup must never hide the
 * application behind a notice.
 */
export function useServiceStatus(): ServiceStatus {
  const [status, setStatus] = useState<ServiceStatus>({
    loading: true,
    maintenance: false,
    signInAvailable: true,
    alkemioServerUrl: null,
  });
  useEffect(() => {
    let active = true;
    const done = (data: Features | null) =>
      active &&
      setStatus({
        loading: false,
        maintenance: data?.maintenance === true,
        signInAvailable: data?.signIn?.available !== false,
        alkemioServerUrl: data?.alkemioServerUrl ?? null,
      });
    fetch('/api/features')
      .then((r) => (r.ok ? (r.json() as Promise<Features>) : null))
      .then(done)
      .catch(() => done(null));
    return () => {
      active = false;
    };
  }, []);
  return status;
}
