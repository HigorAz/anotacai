import { join } from 'node:path';

export const MODEL_IDS = ['parakeet-v3', 'whisper-turbo', 'vad', 'segmentation', 'embedding'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

export type ModelFile = { name: string; bytes: number; sha256: string };
export type Model = {
  url: string;
  bytes: number;
  sha256: string; // of the download
  folder?: string; // the download is a .tar.bz2 and the files are in this folder of it
  tarBytes?: number; // the size of that archive once decompressed; reading stops there
  files: ModelFile[]; // what is installed, and nothing else
};

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

function single(path: string, bytes: number, sha256: string): Model {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return { url: `${RELEASES}/${path}`, bytes, sha256, files: [{ name, bytes, sha256 }] };
}

// Sizes and digests read on 2026-11-24. "Published" digests are GitHub's own, from the releases API, and the
// downloaded bytes were hashed and agreed. The two archives without one are trust on first download.
export const MODELS: Record<ModelId, Model> = {
  // Published (read on 2026-11-28). The speech model of every recording and of dictation. Since 2026-11-28 this
  // is Parakeet Ultra, a fine-tune of Parakeet TDT 0.6b v3 with the same files and almost the same sizes.
  // The name `parakeet-v3` stays: it is the folder the model lives in, so an install that
  // holds v3 is told by the size of its encoder, and the setup puts Ultra in its place.
  'parakeet-v3': {
    url: `${RELEASES}/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8.tar.bz2`,
    bytes: 487_134_290,
    sha256: 'd216b71d7f628b3f2f2a20ee7ead39ff0b075984959eb4bf6ddf8dc8da737c09',
    folder: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8',
    tarBytes: 671_351_808,
    files: [
      {
        name: 'encoder.int8.onnx',
        bytes: 652_282_345,
        sha256: 'b43072e1b721f18a3df03fcfeb763ff7c4debdf29843598a3aba2f703e2780a3',
      },
      {
        name: 'decoder.int8.onnx',
        bytes: 11_845_274,
        sha256: '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922',
      },
      {
        name: 'joiner.int8.onnx',
        bytes: 6_355_277,
        sha256: '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2',
      },
      {
        name: 'tokens.txt',
        bytes: 93_939,
        sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
      },
    ],
  },
  // Trust on first download. The two .onnx files inside match the digests on the author's Hugging Face page.
  'whisper-turbo': {
    url: `${RELEASES}/asr-models/sherpa-onnx-whisper-turbo.tar.bz2`,
    bytes: 563_790_207,
    sha256: 'b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22',
    folder: 'sherpa-onnx-whisper-turbo',
    tarBytes: 1_037_445_632,
    files: [
      {
        name: 'turbo-encoder.int8.onnx',
        bytes: 674_716_297,
        sha256: 'b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b',
      },
      {
        name: 'turbo-decoder.int8.onnx',
        bytes: 361_080_764,
        sha256: '20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547',
      },
      {
        name: 'turbo-tokens.txt',
        bytes: 816_730,
        sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126',
      },
    ],
  },
  // Published.
  vad: single(
    'asr-models/silero_vad.onnx',
    643_854,
    '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
  ),
  // Trust on first download. model.onnx matches the digest on the author's Hugging Face page.
  segmentation: {
    url: `${RELEASES}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`,
    bytes: 6_958_444,
    sha256: '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488',
    folder: 'sherpa-onnx-pyannote-segmentation-3-0',
    tarBytes: 7_576_576,
    files: [
      {
        name: 'model.onnx',
        bytes: 5_992_913,
        sha256: '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079',
      },
    ],
  },
  // Published. The release tag is spelled this way.
  embedding: single(
    'speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx',
    29_596_979,
    '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5',
  ),
};

const PATHS = {
  'parakeet-v3': {
    encoder: 'encoder.int8.onnx',
    decoder: 'decoder.int8.onnx',
    joiner: 'joiner.int8.onnx',
    tokens: 'tokens.txt',
  },
  'whisper-turbo': {
    encoder: 'turbo-encoder.int8.onnx',
    decoder: 'turbo-decoder.int8.onnx',
    tokens: 'turbo-tokens.txt',
  },
  vad: { model: 'silero_vad.onnx' },
  segmentation: { model: 'model.onnx' },
  embedding: { model: '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx' },
} as const satisfies Record<ModelId, Record<string, string>>;

export type ModelPaths<I extends ModelId> = { [K in keyof (typeof PATHS)[I]]: string };

/** Where a model lives inside the models folder. */
export const modelDir = (id: ModelId, dir: string): string => join(dir, id);

/** The files a recognizer needs, inside the same models folder `ensureModel` was given. */
export function modelPaths<I extends ModelId>(id: I, dir: string): ModelPaths<I> {
  const names: Record<string, string> = PATHS[id];
  const paths = Object.entries(names).map(([role, name]) => [role, join(modelDir(id, dir), name)]);
  return Object.fromEntries(paths) as ModelPaths<I>;
}
