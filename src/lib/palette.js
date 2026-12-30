// Chart and data colours. Mirrors src/styles/tokens.css, for code that draws
// on a canvas and cannot read CSS variables cheaply.
export const CHART = Object.freeze({
    brand: '#0f766e',
    brandFill: 'rgba(15, 118, 110, 0.14)',
    accent: '#b4530a',
    accentFill: 'rgba(180, 83, 10, 0.14)',
    ok: '#1c7a4a',
    warn: '#c98a1b',
    danger: '#b3261e',
    dangerFill: 'rgba(179, 38, 30, 0.18)',
    info: '#23628f',
    muted: '#8a9b97',
    track: '#e6eeec',
    // Shades of the brand colour, strongest first.
    brandMid: '#5ea59e',
    brandPale: '#c4dedb',
    // Categories that need telling apart (departments).
    series: Object.freeze(['#0f766e', '#23628f', '#b4530a', '#5b7a2a', '#8a4b6a', '#56666e']),
});
