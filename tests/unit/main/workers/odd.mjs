// Stands in for feedWorker.ts. The text it is given says how it misbehaves.
import { parentPort, workerData } from 'node:worker_threads';
import { packAnswer } from '../../../../src/core/calendar/providers/icsAnswer.ts';

const { text, options } = workerData;
const answer = (bad = 0) => packAnswer({ events: [], later: [], bad, tooMany: false });

switch (text) {
  case 'hang':
    for (;;);
  case 'wait':
    setInterval(() => {}, 1000);
    break;
  case 'memory': {
    const kept = [];
    for (;;) kept.push(new Array(100_000).fill({}));
  }
  case 'throw':
    throw new Error('secret-9f8e7d');
  case 'exit':
    process.exit(3);
    break;
  case 'late':
    parentPort.postMessage(answer());
    setTimeout(() => {
      throw new Error('secret-9f8e7d');
    }, 0);
    break;
  case 'noise':
    console.log('noise-out');
    console.error('noise-err');
    process.stdout.write('noise-out\n');
    setTimeout(() => parentPort.postMessage(answer()), 300); // time for it to arrive
    break;
  case 'sentence':
    parentPort.postMessage('a plain sentence');
    break;
  case 'secret':
    parentPort.postMessage('https://example.com/secret-9f8e7d');
    break;
  case 'throw null':
    throw null;
  case 'throw nothing':
    throw undefined;
  case 'throw odd':
    throw Object.create(null);
  case 'reject':
    Promise.reject(null);
    break;
  case 'answer null':
    parentPort.postMessage(null);
    break;
  case 'answer nothing':
    parentPort.postMessage(undefined);
    break;
  case 'answer events':
    parentPort.postMessage({ read: { events: [], later: [], bad: 0, tooMany: false } });
    break;
  case 'answer too much':
    parentPort.postMessage(new Uint8Array(8_000_001).fill(32));
    break;
  case 'answer twice':
    parentPort.postMessage(answer(1));
    parentPort.postMessage(null);
    break;
  case 'look': {
    // What it sees, in a number of things that are not as they should be.
    const seen = [
      Object.keys(process.env).length === 0,
      process.argv.length === 2,
      // The pace is a number from 1 to 2, how slow this computer is: nothing of the owner's.
      Object.keys(workerData).join() === 'text,options,pace',
      typeof workerData.pace === 'number' && workerData.pace >= 1 && workerData.pace <= 2,
      Object.keys(options).join() === 'calendarId,from,to,keepFrom,keepTo,now,timeZone',
    ];
    parentPort.postMessage(answer(seen.filter((ok) => !ok).length));
    break;
  }
  default:
    setTimeout(() => parentPort.postMessage(answer()), 150); // takes a while
}
