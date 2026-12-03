import { useCallback, useEffect, useRef, useState } from 'react';
import type { LiveControls } from '../../core/display/liveControls.ts';
import { applyLines, type LiveLine, type LiveView } from '../../core/liveLines.ts';
import { imagesInNotes } from '../../core/meetingFile/images.ts';
import type { RecordingNotice } from '../../core/recording/notices.ts';
import { bridgeOf, localZone, mount } from '../shared/bridge.tsx';
import { type ControlAction, RecordingControls, takesPress } from './Controls.tsx';
import { Live, type ShownImage } from './Live.tsx';
import { IMAGE_NOTICE_MS, type ImageNotice, liveModel } from './model.ts';
import { RecordingNotices } from './Notices.tsx';

const bridge = bridgeOf<'live'>();

/**
 * The small pictures of the images the notes point at (meetingFile/images.ts imagesInNotes): only lines of the app's
 * own form for this meeting, by name, at most MAX_IMAGES, by the rule the arguments check uses. Each is asked of the
 * main process once, when it is not shown yet, and shown through a blob: URL of its bytes, let go once its line is
 * gone. A name the main process had nothing for (no such file) is not asked again by this page.
 */
function useShownImages(meetingId: string | undefined, text: string): ShownImage[] {
  const names = meetingId === undefined ? [] : imagesInNotes(text, meetingId);
  const key = `${meetingId ?? ''}\n${names.join('\n')}`;
  const made = useRef(new Map<string, ShownImage>());
  const none = useRef(new Set<string>());
  const of = useRef<string | undefined>(undefined);
  const [, redraw] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the names are what the key is made of
  useEffect(() => {
    if (of.current !== meetingId) {
      for (const s of made.current.values()) URL.revokeObjectURL(s.url);
      made.current.clear();
      none.current.clear();
      of.current = meetingId;
    }
    const wanted = new Set(names);
    for (const [name, s] of made.current)
      if (!wanted.has(name)) {
        URL.revokeObjectURL(s.url);
        made.current.delete(name);
      }
    for (const name of none.current) if (!wanted.has(name)) none.current.delete(name);
    const missing = names.filter((n) => !made.current.has(n) && !none.current.has(n));
    if (missing.length === 0) return;
    for (const name of missing) none.current.add(name); // asked: not again while the answer is on its way
    bridge
      .invoke('live:images', missing)
      .then((previews) => {
        if (of.current !== meetingId) return;
        for (const p of previews) {
          none.current.delete(p.name);
          made.current.set(p.name, {
            name: p.name,
            time: p.time,
            url: URL.createObjectURL(new Blob([p.png as Uint8Array<ArrayBuffer>], { type: 'image/png' })),
          });
        }
        redraw((n) => n + 1);
      })
      .catch(() => {
        // Refused or failed: asked again with the next change of the names.
        for (const name of missing) none.current.delete(name);
      });
  }, [key]);
  useEffect(
    () => () => {
      for (const s of made.current.values()) URL.revokeObjectURL(s.url);
    },
    [],
  );
  return names.flatMap((n) => made.current.get(n) ?? []);
}

function App() {
  const [view, setView] = useState<LiveView>();
  const [lines, setLines] = useState<LiveLine[]>([]);
  const [text, setText] = useState('');
  const [notices, setNotices] = useState<RecordingNotice[]>([]);
  const [controls, setControls] = useState<LiveControls>();
  const lastPress = useRef<{ action: ControlAction; at: number } | undefined>(undefined);
  const [imageNotice, setImageNotice] = useState<ImageNotice>();
  // A notice of an image goes when the owner types, or after a while.
  useEffect(() => {
    if (imageNotice === undefined) return;
    const timer = setTimeout(() => setImageNotice(undefined), IMAGE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [imageNotice]);
  // The revision of the text this window was last given: what it types is based on that one.
  const revision = useRef(-1);

  // A new revision is a text from the main process (the file's, or both kept): it replaces what is shown.
  const take = useCallback((next: LiveView) => {
    setView(next);
    if (next.phase !== 'none' && next.revision !== revision.current) {
      revision.current = next.revision;
      setText(next.text);
    }
  }, []);

  useEffect(() => {
    const offView = bridge.on('live:changed', take);
    const offLines = bridge.on('live:lines', (push) => setLines((shown) => applyLines(shown, push)));
    const offNotices = bridge.on('live:notices-changed', setNotices);
    const offControls = bridge.on('live:recording-changed', setControls);
    void bridge.invoke('live:get').then(take);
    void bridge.invoke('live:notices').then(setNotices);
    void bridge.invoke('live:recording').then(setControls);
    return () => {
      offView();
      offLines();
      offNotices();
      offControls();
    };
  }, [take]);

  const images = useShownImages(view?.phase === 'none' ? undefined : view?.meetingId, text);

  if (!view) return null;
  // What a press does is the main process's to decide; what runs after it comes as live:recording-changed.
  // Pause and Resume say which of the two the button was. A Resume right after a Pause is not taken (a double
  // click on Pause); a Pause always is (Controls.tsx takesPress).
  const press = (action: ControlAction) => {
    const now = performance.now(); // not the clock of the day, which can be set back
    if (!takesPress(action, lastPress.current, now)) return;
    if (action === 'pause' || action === 'resume') lastPress.current = { action, at: now };
    void (
      action === 'start'
        ? bridge.invoke('live:record')
        : action === 'stop'
          ? bridge.invoke('live:stop')
          : bridge.invoke('live:pause', action)
    ).catch(() => {});
  };
  return (
    <Live
      model={liveModel(view, lines, controls?.state)}
      controls={
        <RecordingControls
          controls={controls}
          running={view.phase === 'live'}
          timeZone={localZone()}
          onPress={press}
          onAnnounce={(language) => void bridge.invoke('live:announce', language).catch(() => {})}
        />
      }
      text={text}
      notices={
        <RecordingNotices
          notices={notices}
          onPress={(action) => void bridge.invoke('live:notice-press', action).then(setNotices)}
        />
      }
      onLanguage={(language) => void bridge.invoke('live:language', language).then(take)}
      onPasteImage={() => bridge.invoke('live:paste-image')}
      imageNotice={imageNotice}
      onImageNotice={setImageNotice}
      images={images}
      onOpenImage={(name) => void bridge.invoke('live:open-image', name)}
      onCorrect={(heard, term) => bridge.invoke('live:correct', heard, term)}
      onTerms={() => bridge.invoke('live:terms')}
      onDelete={() => {
        if (view.phase !== 'none' && view.meetingId !== undefined)
          void bridge.invoke('live:delete', view.meetingId).catch(() => {});
      }}
      onType={(next) => {
        setText(next);
        setImageNotice(undefined);
        void bridge.invoke('live:notes', Math.max(revision.current, 0), next).then(take);
      }}
    />
  );
}

mount(<App />);
