/**
 * Something asked once and kept. `read`: true = it was read. No answer isn't kept: the next one who needs it asks again.
 * Asked while it is being read: the same answer, so nothing is asked twice at once.
 */
export function keptAnswer(read: () => Promise<boolean>) {
  let known = false;
  let running: Promise<boolean> | null = null;
  const ask = (again = false): Promise<boolean> => {
    if (running) return running;
    if (known && !again) return Promise.resolve(true);
    running = read()
      .catch(() => false)
      .then(ok => {
        running = null;
        return (known = ok);
      });
    return running;
  };
  return {
    ask,
    /** For something that mustn't go on without it: waits for the answer, and tries once more when none came. */
    sure: async (): Promise<boolean> => (await ask()) || ask(),
  };
}
