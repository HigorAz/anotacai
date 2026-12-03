import { clipboard, type NativeImage, nativeImage } from 'electron';
import type { ClipboardImage, DecodedImage } from '../core/liveImages.ts';
import { PREVIEW_HEIGHT, PREVIEW_MAX_WIDTH } from '../core/meetingFile/images.ts';

// The clipboard and the image codec of Electron, for images pasted into the live notes (core/liveImages.ts). The
// clipboard is read here, in the main process, only when the live window asks for a paste; the decoding and the
// new PNG are Chromium's, never the page's.

/** An image Electron decoded, with its size known before anything is encoded. */
export function decodedOf(image: NativeImage): DecodedImage | undefined {
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  return { width, height, png: () => image.toPNG() };
}

/** An image from the bytes of a file, decoded by Electron. */
export const decodedFromBytes = (bytes: Buffer): DecodedImage | undefined =>
  decodedOf(nativeImage.createFromBuffer(bytes));

/**
 * The system's clipboard. Plain text on it wins: a copy from a spreadsheet brings a picture of the cells too. An
 * image comes as the PNG Chromium makes of what is on the clipboard.
 */
export const systemClipboard = (): ClipboardImage => ({
  hasText: () => clipboard.has('text/plain'),
  async imageBytes(limit) {
    for (const item of await clipboard.read()) {
      if (!item.types.includes('image/png')) continue;
      const blob = await item.getType('image/png');
      if (blob.size > limit) return 'too-large';
      return Buffer.from(await blob.arrayBuffer());
    }
    return undefined;
  },
});

/** A small PNG of an image file's bytes, at most PREVIEW_HEIGHT high and PREVIEW_MAX_WIDTH wide. */
export function previewOf(png: Buffer): Buffer | undefined {
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  if (width <= 0 || height <= 0) return undefined;
  const scale = Math.min(1, PREVIEW_HEIGHT / height, PREVIEW_MAX_WIDTH / width);
  const small = image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: 'good',
  });
  return small.toPNG();
}
