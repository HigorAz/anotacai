import { type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { WindowKind } from '../../core/windows.ts';
import type { Bridge } from '../../shared/ipc.ts';
import './style.css';

/** What the preload put on the page for this window. */
export const bridgeOf = <K extends WindowKind>(): Bridge<K> =>
  (globalThis as unknown as { anotacai: Bridge<K> }).anotacai;

export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function mount(node: ReactNode): void {
  const root = document.getElementById('root');
  if (root) createRoot(root).render(<StrictMode>{node}</StrictMode>);
}
