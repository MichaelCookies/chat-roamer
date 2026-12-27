export function encodePngRgba(size: number, rgba: Buffer): Buffer;

export function decodePngRgba(buf: Buffer): {
  width: number;
  height: number;
  rgba: Buffer;
};

export function generateProfileIcons(options: {
  sourceLogoPath: string;
  outDir: string;
  svg2pngExePath?: string;
}): {
  pngPath: string;
  icoPath: string;
  pngBytes: number;
  icoBytes: number;
};
