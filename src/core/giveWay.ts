import { setImmediate as turn } from 'node:timers/promises';

/**
 * Lets the program notice what came in meanwhile, like the end of its input. Once is not enough: what waits for
 * `setImmediate` goes on before anything new is looked for.
 */
export async function giveWay(): Promise<void> {
  await turn();
  await turn();
}
