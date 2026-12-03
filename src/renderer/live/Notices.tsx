import type { NoticeAction, RecordingNotice } from '../../core/recording/notices.ts';

const LABELS: Record<NoticeAction, string> = { stop: 'Stop recording', keep: 'Keep recording' };

/** The recording notices that hold now, with their buttons. What a button does is decided in the main process. */
export function RecordingNotices({
  notices,
  onPress,
}: {
  notices: RecordingNotice[];
  onPress: (action: NoticeAction) => void;
}) {
  if (notices.length === 0) return null;
  return (
    <div className="recording-notices">
      {notices.map((n) => (
        <p key={n.code} className="notice" role="alert">
          {n.text}{' '}
          {n.actions.map((a) => (
            <button key={a} type="button" onClick={() => onPress(a)}>
              {LABELS[a]}
            </button>
          ))}
        </p>
      ))}
    </div>
  );
}
