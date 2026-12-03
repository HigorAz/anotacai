import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

// A choice of one option, drawn inside the window. A native select element opens its list where Chromium puts it,
// which was another display on the owner's Mac with three (2026-11-26); this list is part of the page, next to
// the control. Keys as a select has them: the arrows, Enter or Space to open and to pick, Home and End, Escape.

export type ChoiceOption = { value: string; label: string };
export type ChoiceState = { open: boolean; active: number };

/** What a key does. `handled`: the page does nothing else with it. `pick`: the option chosen. */
export function choiceKey(
  state: ChoiceState,
  key: string,
  count: number,
  chosen: number,
): { state: ChoiceState; pick?: number; handled: boolean } {
  if (!state.open) {
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ')
      return { state: { open: true, active: chosen }, handled: true };
    return { state, handled: false };
  }
  const at = (active: number) => ({ state: { open: true, active }, handled: true });
  switch (key) {
    case 'ArrowDown':
      return at(Math.min(count - 1, state.active + 1));
    case 'ArrowUp':
      return at(Math.max(0, state.active - 1));
    case 'Home':
      return at(0);
    case 'End':
      return at(count - 1);
    case 'Enter':
    case ' ':
      return { state: { open: false, active: state.active }, pick: state.active, handled: true };
    case 'Escape':
      return { state: { open: false, active: state.active }, handled: true };
    case 'Tab':
      return { state: { open: false, active: state.active }, handled: false };
    default:
      return { state, handled: false };
  }
}

/**
 * Whether a mouse event over an option points at it. A pointer that moves does. A pointer that rests where the
 * list opens does not: the page is told of it all the same (an event with no movement), and before, that made
 * the option under it the current one, so the arrow keys started from the wrong place.
 */
export function pointsAt(e: { movementX: number; movementY: number }): boolean {
  return e.movementX !== 0 || e.movementY !== 0;
}

/** Above the control only when the window has no room for the list under it and has room above. */
export function opensUp(
  control: { top: number; bottom: number },
  listHeight: number,
  windowHeight: number,
): boolean {
  return control.bottom + listHeight > windowHeight && control.top - listHeight >= 0;
}

export function Choice({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: string;
  options: readonly ChoiceOption[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const chosen = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const [state, setState] = useState<ChoiceState>({ open: false, active: chosen });
  const [up, setUp] = useState(false);

  useEffect(() => {
    if (!state.open) return;
    const outside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setState((s) => ({ ...s, open: false }));
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [state.open]);

  useLayoutEffect(() => {
    if (!state.open || !button.current || !list.current) return;
    setUp(opensUp(button.current.getBoundingClientRect(), list.current.offsetHeight, window.innerHeight));
    list.current.querySelector(`[data-index="${state.active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [state.open, state.active]);

  const pick = (i: number) => {
    setState({ open: false, active: i });
    button.current?.focus();
    const option = options[i];
    if (option && option.value !== value) onChange(option.value);
  };

  return (
    <span className="choice" ref={box}>
      <button
        type="button"
        role="combobox"
        name={name}
        value={value}
        ref={button}
        aria-haspopup="listbox"
        aria-expanded={state.open}
        aria-controls={`${id}-list`}
        {...(state.open && { 'aria-activedescendant': `${id}-${state.active}` })}
        onClick={() => setState(state.open ? { ...state, open: false } : { open: true, active: chosen })}
        onKeyDown={(e) => {
          const step = choiceKey(state, e.key, options.length, chosen);
          if (step.handled) e.preventDefault();
          if (step.pick !== undefined) pick(step.pick);
          else setState(step.state);
        }}
      >
        {options[chosen]?.label ?? ''}
      </button>
      {state.open && (
        <div id={`${id}-list`} ref={list} role="listbox" className={up ? 'choice-list up' : 'choice-list'}>
          {options.map((o, i) => (
            <div
              key={o.value}
              id={`${id}-${i}`}
              data-index={i}
              role="option"
              tabIndex={-1}
              aria-selected={o.value === value}
              className={i === state.active ? 'active' : undefined}
              // The button keeps the focus; the keys are its own.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={(e) => {
                if (pointsAt(e) && state.active !== i) setState({ open: true, active: i });
              }}
              onClick={() => pick(i)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                pick(i);
              }}
            >
              {o.label}
            </div>
          ))}
        </div>
      )}
    </span>
  );
}
