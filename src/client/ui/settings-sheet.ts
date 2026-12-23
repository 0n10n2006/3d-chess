import { settings, updateSettings, type Settings } from '../settings.ts';
import { h, segmented, sheet, toggle } from './dom.ts';

const pick = <K extends 'view' | 'board' | 'pieces' | 'anim' | 'quality'>(key: K, label: string, options: [Settings[K], string][]) =>
  segmented<Settings[K]>(label, options, settings[key], (v) => updateSettings({ [key]: v }));
const flag = (key: 'sound' | 'haptics' | 'dots' | 'coords' | 'autoQueen' | 'confirmResign' | 'chat', label: string) =>
  toggle(label, settings[key], (v) => updateSettings({ [key]: v }));

export function openSettings() {
  const volume: HTMLInputElement = h('input', { type: 'range', min: 0, max: 100, value: Math.round(settings.volume * 100), oninput: () => updateSettings({ volume: Number(volume.value) / 100 }) });
  sheet('Settings', [
    pick('view', 'View', [['3d', '3D'], ['2d', 'Flat']]),
    pick('board', 'Board', [['obsidian', 'Obsidian'], ['walnut', 'Walnut'], ['ice', 'Ice'], ['emerald', 'Emerald']]),
    pick('pieces', 'Pieces', [['ivory', 'Ivory'], ['metal', 'Metal'], ['neon', 'Neon'], ['wood', 'Wood']]),
    pick('anim', 'Animations', [['full', 'Full'], ['fast', 'Fast'], ['off', 'Off']]),
    pick('quality', '3D detail', [['auto', 'Auto'], ['high', 'High'], ['low', 'Low']]),
    flag('sound', 'Sound'),
    h('label', { class: 'switch' }, h('span', {}, 'Volume'), volume),
    'vibrate' in navigator && flag('haptics', 'Vibration'),
    flag('dots', 'Show legal moves'),
    flag('coords', 'Show coordinates'),
    flag('autoQueen', 'Always promote to a queen'),
    flag('confirmResign', 'Ask before resigning'),
    flag('chat', 'Show chat'),
  ]);
}
