export interface PhraseColorTheme {
  viHighlight: string;
  viHighlightActive: string;
  outerFrame: string;
  outerFrameActive: string;
  badge: string;
}

const PALETTE: PhraseColorTheme[] = [
  // Slot 1: Indigo
  {
    viHighlight:
      'bg-indigo-100/90 text-indigo-900 border-b-2 border-indigo-400 px-1.5 py-0.5 rounded-md font-semibold transition-all',
    viHighlightActive:
      'bg-indigo-200 text-indigo-950 border-b-2 border-indigo-600 ring-2 ring-indigo-400 px-1.5 py-0.5 rounded-md font-semibold shadow-xs transition-all',
    outerFrame:
      'border-2 border-indigo-300 bg-indigo-50/55 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 transition-all',
    outerFrameActive:
      'border-2 border-indigo-500 bg-indigo-50/90 ring-2 ring-indigo-200 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 shadow-xs transition-all',
    badge: 'bg-indigo-100 text-indigo-800 border border-indigo-300',
  },
  // Slot 2: Amber / Orange
  {
    viHighlight:
      'bg-amber-100/90 text-amber-950 border-b-2 border-amber-400 px-1.5 py-0.5 rounded-md font-semibold transition-all',
    viHighlightActive:
      'bg-amber-200 text-amber-950 border-b-2 border-amber-600 ring-2 ring-amber-400 px-1.5 py-0.5 rounded-md font-semibold shadow-xs transition-all',
    outerFrame:
      'border-2 border-amber-300 bg-amber-50/60 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 transition-all',
    outerFrameActive:
      'border-2 border-amber-500 bg-amber-50/95 ring-2 ring-amber-200 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 shadow-xs transition-all',
    badge: 'bg-amber-100 text-amber-900 border border-amber-300',
  },
  // Slot 3: Violet / Purple
  {
    viHighlight:
      'bg-purple-100/90 text-purple-900 border-b-2 border-purple-400 px-1.5 py-0.5 rounded-md font-semibold transition-all',
    viHighlightActive:
      'bg-purple-200 text-purple-950 border-b-2 border-purple-600 ring-2 ring-purple-400 px-1.5 py-0.5 rounded-md font-semibold shadow-xs transition-all',
    outerFrame:
      'border-2 border-purple-300 bg-purple-50/55 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 transition-all',
    outerFrameActive:
      'border-2 border-purple-500 bg-purple-50/90 ring-2 ring-purple-200 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 shadow-xs transition-all',
    badge: 'bg-purple-100 text-purple-800 border border-purple-300',
  },
  // Slot 4: Sky / Cyan
  {
    viHighlight:
      'bg-sky-100/90 text-sky-900 border-b-2 border-sky-400 px-1.5 py-0.5 rounded-md font-semibold transition-all',
    viHighlightActive:
      'bg-sky-200 text-sky-950 border-b-2 border-sky-600 ring-2 ring-sky-400 px-1.5 py-0.5 rounded-md font-semibold shadow-xs transition-all',
    outerFrame:
      'border-2 border-sky-300 bg-sky-50/55 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 transition-all',
    outerFrameActive:
      'border-2 border-sky-500 bg-sky-50/90 ring-2 ring-sky-200 rounded-xl px-2 pt-1.5 pb-2 sm:px-3 sm:pt-2 sm:pb-2.5 shadow-xs transition-all',
    badge: 'bg-sky-100 text-sky-800 border border-sky-300',
  },
];

export function getPhraseColorTheme(colorSlot: number): PhraseColorTheme {
  const idx = Math.max(0, (colorSlot - 1) % PALETTE.length);
  return PALETTE[idx];
}
