// « Prochaines réunions » (Visio, ADR 040), in the panel and in the main window: those of the account shown, or of all
// the accounts. The main window also offers to sign in, which the calendar needs.
import React from 'react';
import { Icon, Videos } from '@linagora/twake-icons';
import Button from 'cozy-ui/transpiled/react/Buttons';
import type { UiState } from '../shared/ipc';
import { nextMeetings } from '../shared/meetings';
import { twake } from './hooks';

export function Meetings({ state, offerSignin }: { state: UiState; offerSignin: boolean }) {
  const accounts = (state.accounts ?? []).filter(a => !state.accountId || [a.id, 'all'].includes(state.accountId));
  const meetings = nextMeetings(accounts), signedOut = offerSignin ? accounts.filter(a => a.visio?.signin === 'signed-out') : [];
  if (!meetings.length && !signedOut.length) return null;
  return (
    <div className="meetings" data-testid="meetings">
      <div className="sect-h">Prochaines réunions</div>
      {meetings.map(m => (
        <div className="act" key={`${m.account} ${m.id}`}>
          <span className="fi"><Icon icon={Videos} size={18} /></span>
          <div className="txt"><div className="nm" title={m.title}>{m.title}</div><div className="meta">{[m.label, m.hours, m.server].filter(Boolean).join(' · ')}</div></div>
          <Button size="small" variant="secondary" label="Rejoindre" onClick={() => void twake().action({ type: 'join-meeting', url: m.url, account: m.account })} />
        </div>
      ))}
      {signedOut.map(a => (
        <div className="act" key={a.id} data-testid="meetings-signin">
          <span className="fi"><Icon icon={Videos} size={18} /></span>
          <div className="txt"><div className="nm">Visio n'est pas connecté</div><div className="meta">{accounts.length > 1 ? `${a.label} · ` : ''}Pour voir vos réunions et y entrer à votre nom</div></div>
          <Button size="small" variant="secondary" label="Se connecter" onClick={() => void twake().action({ type: 'visio-signin', account: a.id })} />
        </div>
      ))}
    </div>
  );
}
