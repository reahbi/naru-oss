import { createLucideIcon } from 'lucide-react';

/**
 * naru (2026-11-10, flow river map): the flow tab's icon — one winding stream that
 * parts three ways, the map's computer → project → session in one mark. Drawn on
 * lucide's 24 px grid with its stroke, so it sits among the other tab icons.
 */
export const FlowRiverIcon = createLucideIcon('FlowRiver', [
  ['path', { d: 'M2.5 13.5c2.2 0 2.9-1.8 4.9-1.8 1.4 0 2.1.7 3.2.7', key: 'stream' }],
  ['path', { d: 'M10.6 12.4c3.8 0 4.4-6.4 10.9-6.4', key: 'upper' }],
  ['path', { d: 'M10.6 12.4c3.6 0 6 .9 10.9.9', key: 'middle' }],
  ['path', { d: 'M10.6 12.4c3.8 0 4.4 6.3 10.9 6.3', key: 'lower' }],
]);
