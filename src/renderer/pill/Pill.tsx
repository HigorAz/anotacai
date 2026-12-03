/** The tray's line, as it is. A recording starts with its red mark, as in the tray. */
export function Pill({ text }: { text: string }) {
  // The dot is the text's own first character: it gets its colour, and the line still reads as the tray's.
  if (!text.startsWith('●')) return <div className="pill">{text}</div>;
  return (
    <div className="pill recording">
      <span className="dot">●</span>
      {text.slice(1)}
    </div>
  );
}
