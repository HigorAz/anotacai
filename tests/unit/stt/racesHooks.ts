// What the tests of the model store do between two disk calls of the code under test. The mock of node:fs/promises
// lives in each test file and takes its wrapper from here, so that the sweeps can be in files of their own.
// Every disk call the code under test makes can be followed by something another process does.
export type Hooks = {
  after?: ((call: string, path: string) => void) | undefined;
  answer?: ((call: string, path: string, answer: unknown) => unknown) | undefined;
};
export const hooks: Hooks = {};

export function wrapFsPromises(real: Record<string, (...args: unknown[]) => Promise<unknown>>) {
  const wrapped = [
    'lstat',
    'mkdir',
    'open',
    'readdir',
    'realpath',
    'rename',
    'rm',
    'rmdir',
    'stat',
    'unlink',
    'link',
    'copyFile',
  ].map((call) => [
    call,
    async (...args: unknown[]) => {
      const answer = await real[call]?.(...args);
      const path = String(args[['rename', 'link', 'copyFile'].includes(call ?? '') ? 1 : 0]);
      hooks.after?.(call, path);
      return hooks.answer ? hooks.answer(call, path, answer) : answer;
    },
  ]);
  return { ...real, ...Object.fromEntries(wrapped) };
}
