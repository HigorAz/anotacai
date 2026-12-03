import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ReminderRowView, ReminderView } from '../../../src/core/display/reminderDesk.ts';
import { cardLines } from '../../../src/renderer/card/model.ts';
import { ReminderCard } from '../../../src/renderer/card/ReminderCard.tsx';

const row = (over: Partial<ReminderRowView> = {}): ReminderRowView => ({
  key: 'e1@1',
  eventId: 'e1',
  title: 'Standup',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T15:30:00-03:00',
  dueStart: '2026-11-24T15:00:00-03:00',
  isDue: true,
  gongOnCall: false,
  buttons: [
    { id: 'join', label: 'Join', enabled: true },
    { id: 'dismiss', label: 'Dismiss', enabled: true },
  ],
  ...over,
});
const view = (rows: ReminderRowView[], mode: ReminderView['mode'] = 'card'): ReminderView => ({ mode, rows });
const html = (v: ReminderView) => renderToStaticMarkup(<ReminderCard view={v} onPress={() => {}} />);

describe('cardLines', () => {
  test('the time of a row, and what else it should say', () => {
    expect(cardLines(row())).toEqual({ time: '15:00 to 15:30', notes: [] });
    expect(
      cardLines(
        row({
          gongOnCall: true,
          isDue: false,
          linkHost: 'meet.example.com',
          otherStarts: ['2026-11-24T15:10:00-03:00'],
        }),
      ),
    ).toEqual({
      time: '15:00 to 15:30',
      notes: [
        'Gong is on this call',
        'At the same time as the meeting that is due',
        'Join opens meet.example.com',
        'Another calendar says 15:10',
      ],
    });
  });
});

describe('ReminderCard', () => {
  test('a row offers the never-record switches it has, and none when it has none', () => {
    const shown = html(
      view([
        row({ switches: ['meeting', 'series'] }),
        row({ key: 'e2@1', eventId: 'e2', switches: ['meeting'] }),
        row({ key: 'e3@1', eventId: 'e3' }),
      ]),
    );
    expect(shown.match(/>Never record this meeting</g)).toHaveLength(2);
    expect(shown.match(/>Never record this series</g)).toHaveLength(1);
    expect(shown).toContain('data-never="series"');
  });

  test('a row with its buttons, Join and record left out when it is not offered', () => {
    const shown = html(view([row()]));
    expect(shown).toContain('Standup');
    expect(shown).toContain('15:00 to 15:30');
    expect(shown).toContain('>Join<');
    expect(shown).toContain('>Dismiss<');
    expect(shown).not.toContain('Join and record');
    expect(shown).not.toContain('Gong');
  });

  test('Join and record when it is offered, disabled when a rule says never', () => {
    const offered = row({
      buttons: [
        { id: 'join', label: 'Join', enabled: true },
        { id: 'join-and-record', label: 'Join and record', enabled: true },
        { id: 'dismiss', label: 'Dismiss', enabled: true },
      ],
    });
    expect(html(view([offered]))).toMatch(
      /<button type="button" data-button="join-and-record">Join and record/,
    );
    const never = row({
      buttons: [
        { id: 'join', label: 'Join', enabled: true },
        { id: 'join-and-record', label: 'Join and record', enabled: false },
        { id: 'dismiss', label: 'Dismiss', enabled: true },
      ],
    });
    expect(html(view([never]))).toMatch(/<button type="button" data-button="join-and-record" disabled="">/);
  });

  test('overlapping meetings are listed together, each with its own buttons', () => {
    const shown = html(view([row(), row({ key: 'e2@1', eventId: 'e2', title: 'Client Cadence' })]));
    expect(shown.match(/<li/g)).toHaveLength(2);
    expect(shown.match(/>Join</g)).toHaveLength(2);
    expect(shown).toContain('2 meetings');
  });

  test('the card says when Gong is on the call', () => {
    expect(html(view([row({ gongOnCall: true })]))).toContain('Gong is on this call');
  });

  test('the full-screen alert has the same rows and actions, larger', () => {
    const shown = html(view([row()], 'full-screen'));
    expect(shown).toContain('class="reminder full-screen"');
    expect(shown).toContain('>Join<');
    expect(shown).toContain('>Dismiss<');
  });

  test('a row whose meeting has a brief links it; the others do not', () => {
    const shown = html(
      view([row(), row({ key: 'e2@1', eventId: 'e2', title: 'Client Cadence', brief: true })]),
    );
    expect(shown.match(/data-brief="e2">Brief</g)).toHaveLength(1);
    expect(shown.match(/>Brief</g)).toHaveLength(1);
  });

  test('a click on Brief asks for that meeting', () => {
    const asked: string[] = [];
    const element = ReminderCard({
      view: view([row({ brief: true })]),
      onPress: () => {},
      onBrief: (id) => asked.push(id),
    });
    const found: { props: { onClick?: () => void; 'data-brief'?: string } }[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === 'object' && 'props' in node) {
        const el = node as { props: { children?: unknown; 'data-brief'?: string; onClick?: () => void } };
        if (el.props['data-brief'] !== undefined) found.push(el);
        walk(el.props.children);
      }
    };
    walk(element);
    found[0]?.props.onClick?.();
    expect(asked).toEqual(['e1']);
  });

  test('a title is text, never markup', () => {
    expect(html(view([row({ title: '<b>x</b>' })]))).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});

describe('the main language beside Join and record', () => {
  test('a row that can be recorded shows it right after Join and record, short, with its list of three', () => {
    const shown = html(
      view([
        row({
          language: 'en',
          buttons: [
            { id: 'join', label: 'Join', enabled: true },
            { id: 'join-and-record', label: 'Join and record', enabled: true },
            { id: 'dismiss', label: 'Dismiss', enabled: true },
          ],
        }),
      ]),
    );
    expect(shown).toMatch(
      /data-button="join-and-record"[^>]*>Join and record<\/button><span class="short-choice"/,
    );
    expect(shown).toMatch(/role="combobox" value="en"[^>]*name="language">EN<\/button>/);
  });
  test('none without Join and record', () => {
    expect(html(view([row({ language: 'en' })]))).not.toContain('name="language"');
  });
});
