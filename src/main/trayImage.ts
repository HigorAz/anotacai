import { type NativeImage, nativeImage } from 'electron';

const POINTS = 16;
const SCALE = 2;

// A ring with a dot, drawn in code so no binary asset is needed.
export function trayImage(): NativeImage {
  const size = POINTS * SCALE;
  const mid = (size - 1) / 2;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x - mid, y - mid);
      const on = (r > 10 && r < 13.5) || r < 5;
      // Template images use only the alpha channel; Windows needs a colour that shows on a dark taskbar.
      const tone = process.platform === 'darwin' ? 0 : 255;
      pixels.set([tone, tone, tone, on ? 255 : 0], (y * size + x) * 4);
    }
  }
  const image = nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: SCALE });
  image.setTemplateImage(true);
  return image;
}
