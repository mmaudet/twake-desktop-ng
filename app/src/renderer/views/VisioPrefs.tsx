// Preferences › Visio (ADR 039): signing in, for the account shown; reminders of the meetings and keys of the microphone,
// for all of them.
import React, { useState } from 'react';
import Button from 'cozy-ui/transpiled/react/Buttons';
import type { UiConfig, UiState, VisioView } from '../../shared/ipc';
import { shortcutKeys } from '../../shared/launcher';
import { Select, ShortcutCapture } from '../components';
import { twake } from '../hooks';

const SIGNIN: Record<VisioView['signin'], { text: string; button?: string }> = {
  'signed-in': { text: 'Activée : vous entrez dans vos réunions sous votre nom, et vos prochaines réunions s\'affichent dans Twake Desktop NG.' },
  'signed-out': { text: 'Non activée : vous entrez dans les réunions en invité, et vos prochaines réunions ne s\'affichent pas.', button: 'Se connecter' },
  unsupported: { text: 'Gérée par le site de réunions de votre organisation, dans la fenêtre de Visio. Vos prochaines réunions ne s\'affichent pas.', button: 'Ouvrir Visio' },
  unknown: { text: 'État inconnu : le site de réunions de votre organisation ne répond pas.' },
};
const NO_CALENDAR: typeof SIGNIN['signed-in'] = { text: 'Activée : vous entrez dans vos réunions sous votre nom. Vos prochaines réunions s\'afficheront dès que votre agenda répondra.' };
/** In minutes. */
const REMINDERS: [string, string][] = [['', 'Jamais'], ['0', 'À l\'heure du début'], ['5', '5 minutes avant'], ['10', '10 minutes avant'], ['15', '15 minutes avant']];

export function VisioTab({ state, set }: { state: UiState; set: (p: Partial<UiConfig>) => void }) {
  const [capture, setCapture] = useState(false);
  const { visioReminder, visioMicShortcut } = state.config;
  const accounts = state.accounts ?? [], visio = accounts.find(a => a.id === state.accountId)?.visio;
  const mic = visio?.mic ?? accounts.find(a => a.visio)?.visio?.mic;
  const signin = visio && (visio.signin === 'signed-in' && !visio.meetings ? NO_CALENDAR : SIGNIN[visio.signin]);
  return (
    <>
      <h2>Visio</h2>
      <div className="sect" data-testid="visio-signin" data-state={visio?.signin}>
        <div className="srow">
          <div className="lbl">Connexion à Visio<small>{signin?.text ?? 'L\'espace de ce compte n\'a pas Visio.'}</small></div>
          {signin?.button && <Button size="small" label={signin.button} onClick={() => void twake().action({ type: 'visio-signin' })} />}
        </div>
      </div>
      <div className="sect">
        <div className="srow">
          <div className="lbl">Rappel avant une réunion<small>Une notification, même quand toutes les fenêtres sont fermées. Cliquez dessus pour rejoindre la réunion.</small></div>
          <Select value={visioReminder === null ? '' : String(visioReminder)} onChange={v => set({ visioReminder: v === '' ? null : Number(v) })} options={REMINDERS} testid="visio-reminder" />
        </div>
      </div>
      <div className="sect" data-testid="visio-mic">
        <div className="srow">
          <div className="lbl">Raccourci du micro<small>Pendant une réunion, coupe ou rend le micro depuis n'importe quelle application.</small></div>
          {capture
            ? <ShortcutCapture testid="visio-mic-capture" onKeys={keys => { setCapture(false); set({ visioMicShortcut: keys }); }} onCancel={() => setCapture(false)} />
            : mic?.keys
              ? <span className="sc-keys" data-testid="visio-mic-keys">{shortcutKeys(mic.keys, state.platform).map((k, i) => <span key={i} className="kbd">{k}</span>)}</span>
              : <span className="muted" data-testid="visio-mic-keys">aucun</span>}
        </div>
        {mic?.error && <div className="srow"><div className="notice err grow" data-testid="visio-mic-error">{mic.error}</div></div>}
        <div className="srow" style={{ flexWrap: 'wrap', gap: 8 }}>
          <Button size="small" variant="secondary" label="Modifier…" onClick={() => setCapture(true)} data-testid="visio-mic-change" />
          <Button size="small" variant="secondary" label="Par défaut" disabled={visioMicShortcut === ''} onClick={() => set({ visioMicShortcut: '' })} />
          <Button size="small" variant="secondary" label="Aucun" disabled={visioMicShortcut === null} onClick={() => set({ visioMicShortcut: null })} data-testid="visio-mic-none" />
        </div>
      </div>
    </>
  );
}
