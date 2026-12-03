import { describe, expect, test } from 'vitest';
import { linkOf, VIDEO_TITLE, videoFactsOf } from '../../../src/core/recording/videoFacts.ts';

test('the window in front names the recording, with its page and app', () => {
  expect(
    videoFactsOf(
      '{"app":"Google Chrome","bundleId":"com.google.Chrome","title":"Keynote - YouTube","trusted":true,"url":"https://www.example.com/watch?v=1"}',
    ),
  ).toEqual({ title: 'Keynote - YouTube', link: 'https://www.example.com/watch', app: 'Google Chrome' });
});

test('without Accessibility only the app is known, and the recording is a Video', () => {
  expect(videoFactsOf('{"app":"VLC","bundleId":"org.videolan.vlc","trusted":false}')).toEqual({
    title: VIDEO_TITLE,
    app: 'VLC',
  });
});

test('Anotaçaí in front (its popover or menu) says nothing of the video', () => {
  expect(
    videoFactsOf('{"app":"Anotaçaí","bundleId":"app.anotacai.desktop","title":"Settings","trusted":true}'),
  ).toEqual({
    title: VIDEO_TITLE,
  });
});

test('an answer that is not one, and an address that is no web page, are left out', () => {
  for (const answer of [undefined, '', 'x', '[]', 'null', '{"error":"unknown-command"}'])
    expect(videoFactsOf(answer), String(answer)).toEqual({ title: VIDEO_TITLE });
  expect(videoFactsOf('{"title":"A","url":"javascript:alert(1)"}')).toEqual({ title: 'A' });
  expect(videoFactsOf(`{"title":"${'x'.repeat(201)}"}`)).toEqual({ title: VIDEO_TITLE });
  expect(videoFactsOf('{"title":"   "}')).toEqual({ title: VIDEO_TITLE });
});

describe('the link keeps the page, never its query', () => {
  test('the query and the fragment go, and so do a name and password in the address', () => {
    expect(linkOf('https://www.example.com/talk?token=s3cret&utm_source=x#t=10')).toBe(
      'https://www.example.com/talk',
    );
    expect(linkOf('https://ana:pw@example.com/a/b?x=1')).toBe('https://example.com/a/b');
    expect(linkOf('http://example.com')).toBe('http://example.com/');
  });

  test('YouTube keeps only which video it is: its v, nothing else', () => {
    expect(linkOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&t=42s&si=abc')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(linkOf('https://m.youtube.com/watch?v=dQw4w9WgXcQ&pp=xyz')).toBe(
      'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(linkOf('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('https://youtu.be/dQw4w9WgXcQ');
    // A v that is no video id is dropped too.
    expect(linkOf('https://www.youtube.com/watch?v=<script>')).toBe('https://www.youtube.com/watch');
    // Another site's v is a query like any other.
    expect(linkOf('https://example.com/watch?v=dQw4w9WgXcQ')).toBe('https://example.com/watch');
  });

  test('what is no web page is no link', () => {
    for (const raw of ['javascript:alert(1)', 'file:///Users/ana/a.mp4', 'not an address', ''])
      expect(linkOf(raw), raw).toBeUndefined();
  });

  test('the front window gives its link cleaned', () => {
    expect(
      videoFactsOf(
        '{"title":"Talk","url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracking","app":"Google Chrome"}',
      ),
    ).toEqual({ title: 'Talk', link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', app: 'Google Chrome' });
  });
});
