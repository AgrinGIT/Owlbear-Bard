const paths = {
  wave: "M2 10v4m4-9v14m4-17v20m4-15v10m4-13v16m4-10v4",
  gear: "M10 2h4l.7 2.2 2 .9 2.1-1 2 3.5-1.6 1.7.2 2.7 1.7 1.4-2.2 4-2.4-.6-1.9 1.2-.6 3h-4l-.6-3-2-1.2-2.3.6-2.2-4 1.7-1.4.2-2.7-1.6-1.7 2-3.5 2.1 1 2-.9Z M15 11.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  disc: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0M6 12q0-3 3-5m9 5q0 3-3 5",
  note: "M9 17V6l11-3v12M9 17a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0m11-2a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0",
  pause: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 9v6m4-6v6",
  stop: "M6 4h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V6q0-2 2-2Z",
  play: "M6 4v16l13-8Z",
  next: "M4 4v16l12-8ZM20 4v16",
  prev: "M20 4v16L8 12ZM4 4v16",
  shuffle: "M3 6h2c6 0 8 12 14 12h2l-3-3m3 3-3 3M3 18h2q3 0 5-4m4-5q2-3 5-3h2l-3-3m3 3-3 3",
  repeat: "M3 11V9q0-4 4-4h13l-3-3m3 3-3 3M21 13v2q0 4-4 4H4l3-3m-3 3 3 3",
  sound: "M3 9h4l5-5v16l-5-5H3ZM16 8q4 4 0 8m3-11q6 7 0 14",
  mute: "M3 9h4l5-5v16l-5-5H3Zm13 0 6 6m0-6-6 6",
  bolt: "M14 2 3 14h8l-1 8 11-12h-8Z",
  fire: "M12 22q-11-1-6-13l3 4Q13 8 10 2q8 4 9 12 0 7-7 8Z",
  door: "M2 21h20M5 21V5l10-3v19m0-15h4v15m-7-9v1",
  bell: "M3 19h18M6 19v-6a6 6 0 0 1 12 0v6M12 2v2M3 5l2 2m16-2-2 2",
  rain: "M5 16a4 4 0 0 1 0-8 7 7 0 0 1 13 1 4 4 0 0 1 1 7M9 14l-2 6m6-4-2 6m6-8-2 6",
  city: "M2 21h20M5 21V3l9 3v15m0-11h5v11M9 8v2m0 4v2",
};

export type Icon = keyof typeof paths;

export function icon(name: Icon) {
  return `<svg class="bard-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}
