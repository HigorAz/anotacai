import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { noticeTexts } from '../../../src/core/recording/notices.ts';
import { Live } from '../../../src/renderer/live/Live.tsx';
import { liveModel } from '../../../src/renderer/live/model.ts';
import { RecordingNotices } from '../../../src/renderer/live/Notices.tsx';

const texts = noticeTexts('darwin', 180);

test('the stop suggestion has Stop and Keep recording; not hearing the other side has none', () => {
  const html = renderToStaticMarkup(
    <RecordingNotices
      notices={[
        { code: 'noOtherSide', text: texts.noOtherSide, actions: [] },
        { code: 'stopSuggested', text: texts.stopSuggested, actions: ['stop', 'keep'] },
      ]}
      onPress={() => {}}
    />,
  );
  expect(html).toContain(texts.noOtherSide);
  expect(html).toContain(texts.stopSuggested);
  expect(html.match(/<button/g)).toHaveLength(2);
  expect(html).toContain('>Stop recording</button>');
  expect(html).toContain('>Keep recording</button>');
});

test('no notice, nothing shown', () => {
  expect(renderToStaticMarkup(<RecordingNotices notices={[]} onPress={() => {}} />)).toBe('');
});

test('the live window shows the notices above the panes', () => {
  const html = renderToStaticMarkup(
    <Live
      model={liveModel({ phase: 'none' }, [])}
      text=""
      onType={() => {}}
      notices={
        <RecordingNotices
          notices={[{ code: 'noOtherSide', text: texts.noOtherSide, actions: [] }]}
          onPress={() => {}}
        />
      }
    />,
  );
  expect(html.indexOf(texts.noOtherSide)).toBeGreaterThan(-1);
  expect(html.indexOf(texts.noOtherSide)).toBeLessThan(html.indexOf('class="panes"'));
});
