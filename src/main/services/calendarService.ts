import { randomUUID } from 'node:crypto';
import { app, powerMonitor, shell } from 'electron';
import { createSnapshotWriter } from '../../core/calendar/agendaSnapshot.ts';
import { MICROSOFT_CLIENT_ID } from '../../core/calendar/clients.ts';
import { feedSecret } from '../../core/calendar/feedBook.ts';
import { FEED, type OpenFeed } from '../../core/calendar/feeds.ts';
import { type GoogleEndpoints, googleIdentity } from '../../core/calendar/googleAuth.ts';
import { type GraphConfig, graphIdentity } from '../../core/calendar/graphAuth.ts';
import { type MenuAction, openable } from '../../core/calendar/menu.ts';
import { EventKitProvider } from '../../core/calendar/providers/eventkit.ts';
import { GoogleProvider } from '../../core/calendar/providers/google.ts';
import { GraphProvider } from '../../core/calendar/providers/graph.ts';
import { IcsProvider } from '../../core/calendar/providers/ics.ts';
import {
  CalendarService,
  type CalendarServiceDeps,
  EVENTKIT_MS,
  GRAPH_MS,
  type Source,
} from '../../core/calendar/service.ts';
import { measurePace, paced } from '../../core/pace.ts';
import type { SecretStore } from '../../core/secrets.ts';
import type { SettingsService } from '../../core/settings/service.ts';
import { onClockChange } from '../clockChange.ts';
import { accountOpener } from './accountOpener.ts';
import { createFeedReader } from './feedReader.ts';
import { createGoogleAuth } from './googleAuth.ts';
import { createGraphAuth } from './graphAuth.ts';
import { createHelper } from './helper.ts';

const HELPER_MS = 20_000;
const REQUEST_MS = 120_000; // it waits for the owner

const now = () => new Date();

export type CalendarOptions = {
  settings: SettingsService;
  secrets: Pick<SecretStore, 'read' | 'write' | 'remove'>;
  feedWorker: URL;
  agendaPath: string;
  onChange: () => void;
  platform?: string;
  /** The client of Google this build carries (scripts/lib/googleClient.ts). An empty id: none. */
  googleClient: { clientId: string; clientSecret: string };
  /** Only in the test build: in place of the real ones. Nothing reaches Microsoft, and Google is a server of the test. */
  test?: {
    source: () => Source;
    fetch: typeof fetch;
    read: CalendarServiceDeps['settings'];
    /** The sign-in and the calendar of a made-up Google, and what stands in for the browser. */
    google?: { endpoints: GoogleEndpoints; origin: string; open: (url: string) => Promise<void> };
  };
};

/** Where the secret of the owner's own client of Google is kept, encrypted. */
export const GOOGLE_CLIENT_SECRET = 'google-client-secret';

export type RunningCalendar = {
  service: CalendarService;
  click: (action: MenuAction) => void;
  close: () => void;
};

/** The calendars of the app. Everything that is decided is in core. */
export function startCalendar(options: CalendarOptions): RunningCalendar {
  const { settings, secrets, test, platform = process.platform } = options;
  const log = (line: string) => console.info(line);
  const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const helpers: { close(): void }[] = [];
  // How slow this computer is, measured once: what a feed may cost is counted on a clock slower by it.
  const pace = measurePace();
  log(`calendar: pace ${pace.toFixed(2)}`);
  const readFeed = createFeedReader({ worker: options.feedWorker, pace });

  function openEventKit(): Source {
    const helper = createHelper(HELPER_MS);
    helpers.push(helper);
    return {
      provider: new EventKitProvider(helper, now),
      timeoutMs: EVENTKIT_MS,
      close() {
        helper.close();
        helpers.splice(helpers.indexOf(helper), 1);
      },
    };
  }

  async function requestAccess(): Promise<void> {
    const helper = createHelper(REQUEST_MS);
    helpers.push(helper);
    try {
      await helper.run(['calendar', 'request']);
    } finally {
      helpers.splice(helpers.indexOf(helper), 1);
    }
  }

  function openFeed(address: string): OpenFeed {
    const provider = new IcsProvider({
      urls: [address],
      names: [FEED],
      fetch: test?.fetch ?? ((...request) => fetch(...request)),
      now,
      get timeZone() {
        return timeZone();
      },
      read: readFeed,
      cpu: paced(() => {
        const { user, system } = process.cpuUsage();
        return (user + system) / 1000;
      }, pace),
    });
    return { provider, close: () => provider.close() };
  }

  const graphOpener = accountOpener<GraphConfig>({
    service: 'graph',
    secrets,
    auth: (config, store, name, hint) =>
      createGraphAuth({ config, secrets: store, name, hint, onAccountChange() {} }),
    source(auth) {
      const provider = new GraphProvider({
        getToken: (forceRefresh) => auth.getToken(forceRefresh),
        fetch: (...request) => fetch(...request),
        now,
      });
      return { provider, timeoutMs: GRAPH_MS, close: () => provider.forget() };
    },
    identity: graphIdentity,
  });

  const googleOpener = accountOpener<{ clientId?: string }>({
    service: 'google',
    secrets,
    auth(config, store, name, hint) {
      // A client of the owner's own, with its secret read when a token is asked for; else the one of this build.
      const own = config.clientId;
      const client =
        own === undefined
          ? {
              clientId: options.googleClient.clientId,
              ...(options.googleClient.clientSecret !== '' && {
                clientSecret: options.googleClient.clientSecret,
              }),
            }
          : {
              clientId: own,
              clientSecret: async () => {
                const found = await secrets.read(GOOGLE_CLIENT_SECRET);
                return found.state === 'found' ? found.text : undefined;
              },
            };
      return createGoogleAuth({
        config: client,
        secrets: store,
        name,
        hint,
        onAccountChange() {},
        ...(test?.google && { endpoints: test.google.endpoints, open: test.google.open, fetch: test.fetch }),
      });
    },
    source(auth) {
      const provider = new GoogleProvider({
        getToken: (forceRefresh) => auth.getToken(forceRefresh),
        fetch: test?.fetch ?? ((...request) => fetch(...request)),
        now,
        ...(test?.google && { origin: test.google.origin }),
      });
      return { provider, timeoutMs: GRAPH_MS, close: () => provider.forget() };
    },
    identity: googleIdentity,
  });

  const eventkit = test
    ? { open: test.source, request: async () => {} }
    : platform === 'darwin'
      ? { open: openEventKit, request: requestAccess }
      : undefined;
  const agenda = createSnapshotWriter({
    path: options.agendaPath,
    onError: (code) => log(`calendar: the agenda file was not written (${code})`),
  });
  const service = new CalendarService({
    now,
    timeZone,
    setTimer(fn, ms) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    settings: test?.read ?? (() => settings.get()),
    current: () => settings.current(),
    setSettings: (patch) => settings.set(patch),
    ...(eventkit && { eventkit }),
    feeds: { address: (id) => secrets.read(feedSecret(id)), open: openFeed },
    ...(!test && { graph: graphOpener }),
    ...((!test || test.google) && { google: googleOpener }),
    newId: () => randomUUID().slice(0, 8),
    builtIn: () => ({
      ...(MICROSOFT_CLIENT_ID !== '' && { graph: MICROSOFT_CLIENT_ID }),
      google: options.googleClient.clientId !== '',
    }),
    onChange: options.onChange,
    writeSnapshot: (snapshot, atOnce) => (atOnce ? agenda.writeNow(snapshot) : void agenda.write(snapshot)),
    log,
  });

  function join(eventId: string): void {
    const address = openable(service.joinAddress(eventId, now()));
    // What goes wrong may quote the address.
    if (address !== undefined)
      shell.openExternal(address).catch(() => log('calendar: a link was not opened'));
  }

  function click(action: MenuAction): void {
    if (action.type === 'join') join(action.eventId);
    else if (action.type === 'refresh') void service.refresh();
    else if (action.type === 'allow') void service.allow();
    else if (action.type === 'sign-in') void service.connect(action.account, action.id);
  }

  function close(): void {
    service.close();
    for (const helper of [...helpers]) helper.close();
  }

  powerMonitor.on('resume', () => service.wake());
  powerMonitor.on('unlock-screen', () => void service.refresh());
  onClockChange(() => void service.refresh(), platform);
  app.on('will-quit', close);
  return { service, click, close };
}
