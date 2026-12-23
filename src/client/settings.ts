export interface Settings {
  view: '3d' | '2d';
  board: 'obsidian' | 'walnut' | 'ice' | 'emerald';
  pieces: 'ivory' | 'metal' | 'neon' | 'wood';
  anim: 'full' | 'fast' | 'off';
  quality: 'auto' | 'high' | 'low';
  sound: boolean; volume: number; haptics: boolean;
  dots: boolean; coords: boolean; autoQueen: boolean; confirmResign: boolean; chat: boolean;
}
const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const defaults: Settings = {
  view: '3d', board: 'obsidian', pieces: 'ivory', anim: reduced ? 'off' : 'full', quality: 'auto',
  sound: true, volume: 0.7, haptics: true, dots: true, coords: true, autoQueen: false, confirmResign: true, chat: true,
};
const KEY = 'chess.settings', listeners = new Set<(s: Settings) => void>();
function load(): Settings {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { ...defaults }; }
}
export const settings: Settings = load();
export function updateSettings(patch: Partial<Settings>) {
  Object.assign(settings, patch);
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode: keep in memory */ }
  for (const l of listeners) l(settings);
}
export function onSettings(fn: (s: Settings) => void): () => void { listeners.add(fn); return () => void listeners.delete(fn); }
