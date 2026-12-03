import { useState } from 'react';
import type { ConnectEntryId } from '../../core/claude/connectPanel.ts';
import type { ProbeResult } from '../../core/claude/connectProbe.ts';
import type { ConnectView } from '../../shared/ipc.ts';

export type ConnectActions = {
  /** The main process copies the text it made, never one from this page. */
  copy: (id: ConnectEntryId) => Promise<boolean>;
  test: () => Promise<ProbeResult>;
  look: () => void;
};

/** How to connect Claude to the Anotaçaí server. The texts are made in the main process (core/claude/connectPanel). */
export function ConnectPanel({
  view,
  actions,
}: {
  view: ConnectView | undefined;
  actions: ConnectActions | undefined;
}) {
  const [copied, setCopied] = useState<ConnectEntryId>();
  const [tested, setTested] = useState<ProbeResult>();
  const [testing, setTesting] = useState(false);
  return (
    <div className="connect">
      <div className="card">
        <h3>Connect Claude to your meetings</h3>
        <p>
          Claude can search your meetings through the Anotaçaí server, which reads the meetings folder only
          and works while Anotaçaí is closed. Paste one of these into Claude yourself: Anotaçaí never changes
          the settings of Claude Code or Claude Desktop.
        </p>
        <p>
          Claude starts the server with Node 22 or newer. Anotaçaí looks for Node where its installers put it
          and uses the first one that answers with version 22 or newer. If Node or Anotaçaí moves, or Node is
          upgraded to another place, copy the text again.
        </p>
        {view === undefined && <p>Looking for Node...</p>}
        {view && !view.ok && (
          <>
            <p className="problem" role="alert">
              {view.reason}
            </p>
            <p>Anotaçaí looked here:</p>
            <ul>
              {view.looked.map((path) => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          </>
        )}
        {view?.ok && (
          <>
            {view.warning && (
              <p className="problem" role="alert">
                {view.warning}
              </p>
            )}
            <p>
              Node in use: <code>{view.node}</code>
            </p>
            {view.entries.map((entry) => (
              <div key={entry.id}>
                <h4>{entry.label}</h4>
                <pre>
                  <code>{entry.text}</code>
                </pre>
                {entry.hint && <p>{entry.hint}</p>}
                <button
                  type="button"
                  onClick={() =>
                    void actions?.copy(entry.id).then((ok) => setCopied(ok ? entry.id : undefined))
                  }
                >
                  Copy
                </button>
                {copied === entry.id && <span role="status"> Copied.</span>}
              </div>
            ))}
            <p>After pasting, restart Claude Code, or quit Claude Desktop fully and open it again.</p>
            <button
              type="button"
              disabled={testing}
              onClick={() => {
                if (!actions) return;
                setTesting(true);
                void actions
                  .test()
                  .then(setTested)
                  .finally(() => setTesting(false));
              }}
            >
              Test the server
            </button>
          </>
        )}
        <button type="button" onClick={() => actions?.look()}>
          Look again
        </button>
        {tested && (
          <p className={tested.ok ? undefined : 'problem'} role="status">
            {tested.message}
          </p>
        )}
      </div>
    </div>
  );
}
