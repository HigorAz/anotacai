import { Engine } from '../core/stt/engine.ts';
import { fakeModel, fakePrint } from './fakeRecognizer.ts';
import { findPort } from './port.ts';
import { readWav } from './wavFile.ts';

// The transcription process of the test build (electron.vite.config.ts builds it only there): the real engine
// with the recognizer of fakeRecognizer.ts, so a recording of the test tones ends in phrases without a model.

const port = findPort();
if (port) {
  const engine = new Engine({
    load: fakeModel,
    readWav,
    diarize: async () => [],
    print: fakePrint,
    emit: (e) => port.send(e),
  });
  port.listen((message) => engine.handle(message));
  // A name the check of the app that ships looks for (tests/e2e/packaged.spec.ts): it must not be there.
  Object.assign(globalThis, { anotacaiFakeRecognizer: engine });
}
