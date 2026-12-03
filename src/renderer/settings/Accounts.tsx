import { useState } from 'react';
import type { AccountId } from '../../core/calendar/accounts.ts';
import {
  GOOGLE_STEPS,
  MICROSOFT_STEPS,
  ONE_CLICK_NOTE,
  OWN_NOTE,
} from '../../core/calendar/ownRegistration.ts';
import type { CalendarView } from '../../core/calendar/view.ts';
import type { Settings } from '../../core/settings/schema.ts';
import type { SettingsPatch } from '../../shared/ipc.ts';
import { type AccountRow, accountCard, graphPatch } from './model.ts';

// The accounts a calendar is read from after a sign-in, several of each service, and the two ways to sign in:
// one click through the registration of this build, or a registration the owner made themselves, with the
// steps to make one. A registration is for every account of its service.

export type AccountsActions = {
  set: (patch: SettingsPatch) => void;
  /** Signs in to one more account of a service. */
  connectAccount?: (account: AccountId) => void;
  signInAgain?: (account: AccountId, id: string) => void;
  disconnectAccount?: (account: AccountId, id: string) => void;
  renameAccount?: (account: AccountId, id: string, name: string) => void;
  /** Answers with why it was not saved, if it was not. */
  saveGoogleClient?: (client: { clientId: string; clientSecret: string }) => Promise<string | undefined>;
  copyAdminLink?: () => void;
};

type Props = { settings: Settings; calendar: CalendarView; actions: AccountsActions };

/** One account: its name, what it says, and what can be done about it alone. */
function Row({
  id,
  row,
  signInAgain,
  actions,
}: {
  id: AccountId;
  row: AccountRow;
  signInAgain: string;
  actions: AccountsActions;
}) {
  const [name, setName] = useState<string>();
  return (
    <li className="account">
      {name === undefined ? (
        <strong>{row.name}</strong>
      ) : (
        <label>
          Name
          <input name="accountName" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
      )}{' '}
      <span className="state">{row.state}</span>
      <p className="hint">In a rule by calendar, its calendar id is {row.calendarId}.</p>
      <div className="actions">
        {row.signIn && (
          <button type="button" onClick={() => actions.signInAgain?.(id, row.id)}>
            {signInAgain}
          </button>
        )}
        {name === undefined ? (
          <button type="button" onClick={() => setName(row.name)}>
            Rename
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              actions.renameAccount?.(id, row.id, name);
              setName(undefined);
            }}
          >
            Save name
          </button>
        )}
        <button type="button" onClick={() => actions.disconnectAccount?.(id, row.id)}>
          Disconnect
        </button>
      </div>
    </li>
  );
}

function Buttons({
  calendar,
  id,
  actions,
}: {
  calendar: CalendarView;
  id: AccountId;
  actions: AccountsActions;
}) {
  const card = accountCard(calendar, id);
  return (
    <>
      {card.line && <p className="state">{card.line}</p>}
      {card.rows.length > 0 && (
        <ul className="accounts">
          {card.rows.map((row) => (
            <Row key={row.id} id={id} row={row} signInAgain={card.signInAgain} actions={actions} />
          ))}
        </ul>
      )}
      <div className="actions">
        {card.connect && (
          <button type="button" onClick={() => actions.connectAccount?.(id)}>
            {card.connect}
          </button>
        )}
      </div>
      {card.connect && <p className="hint">{ONE_CLICK_NOTE}</p>}
    </>
  );
}

function Steps({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="steps">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

function Google({ settings, calendar, actions }: Props) {
  const own = settings.calendars.google.clientId ?? '';
  const [clientId, setClientId] = useState(own);
  const [clientSecret, setClientSecret] = useState('');
  const [problem, setProblem] = useState<string>();
  const save = (client: { clientId: string; clientSecret: string }) =>
    void actions.saveGoogleClient?.(client).then((said) => {
      setProblem(said);
      if (said === undefined) setClientSecret('');
    });
  return (
    <div className="card">
      <h3>Google Calendar</h3>
      <Buttons calendar={calendar} id="google" actions={actions} />
      <details>
        <summary>Use your own registration</summary>
        <p className="hint">{OWN_NOTE}</p>
        <Steps steps={GOOGLE_STEPS} />
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <label>
          Client id
          <input name="googleClientId" value={clientId} onChange={(e) => setClientId(e.target.value)} />
        </label>
        <label>
          Client secret
          <input
            type="password"
            name="googleClientSecret"
            placeholder={own === '' ? '' : 'Kept encrypted. Leave empty to keep it'}
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
          />
        </label>
        <div className="actions">
          <button type="button" onClick={() => save({ clientId, clientSecret })}>
            Save
          </button>
          {own !== '' && (
            <button
              type="button"
              onClick={() => {
                setClientId('');
                save({ clientId: '', clientSecret: '' });
              }}
            >
              Remove my client
            </button>
          )}
        </div>
      </details>
    </div>
  );
}

function Microsoft({ settings, calendar, actions }: Props) {
  const [clientId, setClientId] = useState(settings.calendars.graph.clientId ?? '');
  const [tenant, setTenant] = useState(settings.calendars.graph.tenant ?? '');
  return (
    <div className="card">
      <h3>Microsoft 365</h3>
      <Buttons calendar={calendar} id="graph" actions={actions} />
      <p className="hint">
        Does your organization ask for an administrator to approve? They approve Anotaçaí once, for everyone,
        at an address of Microsoft.
      </p>
      <div className="actions">
        <button type="button" onClick={() => actions.copyAdminLink?.()}>
          Copy a link for your administrator
        </button>
      </div>
      <details>
        <summary>Use your own registration</summary>
        <p className="hint">{OWN_NOTE}</p>
        <Steps steps={MICROSOFT_STEPS} />
        <label>
          App id
          <input name="clientId" value={clientId} onChange={(e) => setClientId(e.target.value)} />
        </label>
        <label>
          Tenant
          <input name="tenant" value={tenant} onChange={(e) => setTenant(e.target.value)} />
        </label>
        <button type="button" onClick={() => actions.set(graphPatch(clientId, tenant))}>
          Save
        </button>
      </details>
    </div>
  );
}

export function Accounts(props: Props) {
  return (
    <>
      <Google {...props} />
      <Microsoft {...props} />
    </>
  );
}
