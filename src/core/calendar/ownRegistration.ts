// How someone registers the app themselves, at Google and at Microsoft, so that they sign in through a
// registration of their own and need trust nothing of this project's. The settings page shows these steps and
// the guide (docs/guide.md) prints the same ones: a test holds the two together.
//
// The names are those of the consoles on 2026-11-29. No addresses: the pages move, and their names are found.

export const GOOGLE_STEPS: readonly string[] = [
  'In Google Cloud Console, signed in with your Google account, make a new project.',
  'APIs and Services, Library: find the Google Calendar API and turn it on.',
  'Google Auth Platform, Get started: any app name, your own address as the support address, audience External.',
  'Audience, Test users: add your own Google address. In Testing Google ends a sign-in after seven days; Publish app, on the same page, stops that.',
  'Data Access, Add or remove scopes: openid, userinfo.email and calendar.events.readonly.',
  'Clients, Create client, application type Desktop app. Copy its client id and its client secret into the fields here and press Save.',
];

export const MICROSOFT_STEPS: readonly string[] = [
  'In the Microsoft Entra admin center: App registrations, New registration. Supported account types: accounts in your organization, or in any organization and personal Microsoft accounts.',
  'Authentication, Add a platform, Mobile and desktop applications, with http://localhost as the redirect address.',
  'API permissions: Microsoft Graph, delegated, Calendars.Read. Some organizations need an administrator to consent.',
  'Copy the Application (client) id into App id and the Directory (tenant) id into Tenant here (an empty Tenant means any work account), and press Save.',
];

/** What the owner is told of a sign-in through the registration of this build. */
export const ONE_CLICK_NOTE =
  'The sign-in opens in your browser and is between this computer and the service: nothing passes through a server of Anotaçaí, and the calendar is only read.';

/** What a registration of the owner's own changes. */
export const OWN_NOTE =
  'With a registration of your own the consent screen shows the name you gave it, and nothing of the sign-in depends on this project. It is used for every account of this service: changing or removing it means signing in to each of them again.';
