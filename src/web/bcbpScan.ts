// Minimal structural types: the Shape Detection API is not in TypeScript's DOM lib,
// and `BarcodeDetector` is a browser API, not a dependency.
export interface DetectedCode {
  rawValue: string;
}

export interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<DetectedCode[]>;
}

export type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

export const BOARDING_PASS_FORMATS: readonly string[] = ['pdf417', 'aztec', 'qr_code', 'data_matrix'];

export function barcodeDetectorConstructor(scope: object = globalThis): BarcodeDetectorConstructor | undefined {
  const ctor = (scope as { BarcodeDetector?: unknown }).BarcodeDetector;
  return typeof ctor === 'function' ? (ctor as BarcodeDetectorConstructor) : undefined;
}

export type ScanSupport = 'ready' | 'unsupported';

/** Camera scanning is offered only when both the detector and `getUserMedia` exist. */
export function scanSupport(scope: object = globalThis): ScanSupport {
  const media = (scope as { navigator?: { mediaDevices?: { getUserMedia?: unknown } } }).navigator?.mediaDevices;
  return barcodeDetectorConstructor(scope) && typeof media?.getUserMedia === 'function' ? 'ready' : 'unsupported';
}

export type CameraFailure = 'denied' | 'unavailable';

/** `NotAllowedError` / `SecurityError`: permission refused or blocked by policy. Anything else: no usable camera. */
export function cameraFailure(err: unknown): CameraFailure {
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError'
    ? 'denied'
    : 'unavailable';
}

/**
 * Polls the detector until a code is read or `isCancelled()` turns true. Decode errors are retried:
 * the video element is often not ready on the first frames.
 */
export async function waitForBarcode(
  detector: BarcodeDetectorLike,
  source: ImageBitmapSource,
  isCancelled: () => boolean,
  pause: (ms: number) => Promise<void> = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): Promise<string | null> {
  while (!isCancelled()) {
    const codes = await detector.detect(source).catch(() => []);
    const value = codes.find((code) => code.rawValue)?.rawValue;
    if (value) return value;
    await pause(250);
  }
  return null;
}
