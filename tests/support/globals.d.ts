// React reads this flag to decide whether act() warnings apply; the jsdom UI
// tests set it on globalThis.
declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

export {};
