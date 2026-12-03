// The registration of this project at Microsoft, for the sign-in with one click. Microsoft calls the client id
// of a desktop app a public value: it names the app, proves nothing, and there is no secret with it. A copy of
// this project that is given out under another name must register its own app and put its id here, or leave
// this empty: the consent screen shows the name of the registration this id belongs to.
//
// Registered in Microsoft Entra as a public client ("Mobile and desktop applications", redirect
// http://localhost), for accounts in any organization and personal Microsoft accounts, with the delegated
// permission Calendars.Read.
//
// The client of Google is not here: see scripts/lib/googleClient.ts.
export const MICROSOFT_CLIENT_ID: string = '02ccb9ed-b186-4aae-8e59-f0a48c5d1902';

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/**
 * The address at which an administrator approves the app for everyone in their organization, for one that
 * does not let its people approve it themselves. Undefined when the id cannot be one.
 * https://learn.microsoft.com/entra/identity-platform/v2-admin-consent, read on 2026-11-29.
 */
export function adminConsentUrl(clientId: string): string | undefined {
  if (!GUID.test(clientId)) return undefined;
  const query = new URLSearchParams({
    client_id: clientId,
    scope: 'https://graph.microsoft.com/Calendars.Read',
    redirect_uri: 'http://localhost',
  });
  return `https://login.microsoftonline.com/organizations/v2.0/adminconsent?${query}`;
}
