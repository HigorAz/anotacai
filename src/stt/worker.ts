import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { workerData } from 'node:worker_threads';
import { Engine, type EngineParts } from '../core/stt/engine.ts';
import { findPort } from './port.ts';
import { readWav } from './wavFile.ts';

// The transcription process. It runs under Electron's utility process, and in tests under a worker thread or a
// child process. The models folder comes as the only argument. It is told everything else in messages, and has
// no use for the network: audio and text go to the parent and nowhere else.

/** Objects of the models are only freed when they are collected, which nothing else here would hurry. */
function collect(): void {
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
}

// Loaded on the first request: without the package, everything but a model works and says so.
const recognizer = () => import('./recognizer.ts');

function realParts(models: string): Omit<EngineParts, 'emit'> {
  // The embedding model is loaded with the first print that is asked for, once for the process. Without the model
  // (an install from before it), or when it cannot be loaded, there are no prints and nothing else is different.
  let printer: Promise<((samples: Float32Array) => number[] | undefined) | undefined> | undefined;
  return {
    print: async (samples) => {
      printer ??= recognizer()
        .then((r) => r.voicePrinter(models))
        .catch(() => undefined);
      return (await printer)?.(samples);
    },
    async load(name) {
      const model = await (await recognizer()).loadModel(name, models);
      return {
        ...model,
        free() {
          model.free();
          setImmediate(collect);
        },
      };
    },
    readWav,
    diarize: async (path) => (await recognizer()).diarize(path, models),
    voices: async (path, turns) => (await recognizer()).voices(path, turns, models),
  };
}

const port = findPort();
if (port) {
  const models = String(workerData ?? process.argv.at(-1));
  const engine = new Engine({ ...realParts(models), emit: (e) => port.send(e) });
  port.listen((message) => engine.handle(message));
}
