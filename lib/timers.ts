/*
 * Waiting goes through this object so that tests can replace it with a
 * virtual clock instead of really sleeping (see AGENTS.md › Testing and CI speed).
 */
export const timers = {
  sleep(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  },
};
