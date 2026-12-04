import { describe, expect, it } from 'vitest';
import {
  barcodeDetectorConstructor,
  cameraFailure,
  type DetectedCode,
  scanSupport,
  waitForBarcode,
} from './bcbpScan.ts';

const getUserMedia = (): Promise<object> => Promise.resolve({});
const media = { mediaDevices: { getUserMedia } };

class Detector {
  detect(): Promise<DetectedCode[]> {
    return Promise.resolve([]);
  }
}

describe('scanSupport', () => {
  it('requires both BarcodeDetector and getUserMedia', () => {
    expect(scanSupport({ BarcodeDetector: Detector, navigator: media })).toBe('ready');
    expect(scanSupport({ navigator: media })).toBe('unsupported');
    expect(scanSupport({ BarcodeDetector: Detector, navigator: {} })).toBe('unsupported');
    expect(scanSupport({ BarcodeDetector: Detector, navigator: { mediaDevices: {} } })).toBe('unsupported');
    expect(scanSupport({ BarcodeDetector: Detector })).toBe('unsupported');
    expect(scanSupport({ BarcodeDetector: 'not a constructor', navigator: media })).toBe('unsupported');
    expect(scanSupport({})).toBe('unsupported');
    expect(scanSupport()).toBe('unsupported');
  });

  it('exposes the constructor only when it is a function', () => {
    expect(barcodeDetectorConstructor({ BarcodeDetector: Detector })).toBe(Detector);
    expect(barcodeDetectorConstructor({ BarcodeDetector: 42 })).toBeUndefined();
    expect(barcodeDetectorConstructor({})).toBeUndefined();
  });
});

describe('cameraFailure (manual paste stays the normal path)', () => {
  it('maps permission refusals to "denied"', () => {
    expect(cameraFailure(new DOMException('Permission denied', 'NotAllowedError'))).toBe('denied');
    expect(cameraFailure(new DOMException('Blocked by Permissions-Policy', 'SecurityError'))).toBe('denied');
    expect(cameraFailure({ name: 'PermissionDeniedError' })).toBe('denied');
  });

  it('maps every other failure to "unavailable"', () => {
    expect(cameraFailure(new DOMException('No camera', 'NotFoundError'))).toBe('unavailable');
    expect(cameraFailure(new DOMException('Busy', 'NotReadableError'))).toBe('unavailable');
    expect(cameraFailure(new TypeError('not a function'))).toBe('unavailable');
    expect(cameraFailure(undefined)).toBe('unavailable');
    expect(cameraFailure(null)).toBe('unavailable');
  });
});

describe('waitForBarcode', () => {
  it('retries until a code is read and returns its raw value', async () => {
    let calls = 0;
    const detector = {
      async detect(): Promise<DetectedCode[]> {
        calls += 1;
        if (calls === 1) throw new DOMException('Video not ready', 'InvalidStateError');
        if (calls === 2) return [];
        return [{ rawValue: 'M1DUPONT' }];
      },
    };
    const pauses: number[] = [];
    const value = await waitForBarcode(
      detector,
      {} as ImageBitmapSource,
      () => false,
      async (ms) => {
        pauses.push(ms);
      },
    );
    expect(value).toBe('M1DUPONT');
    expect(calls).toBe(3);
    expect(pauses).toEqual([250, 250]);
  });

  it('returns null when cancelled before a code is read', async () => {
    let calls = 0;
    const detector = {
      async detect(): Promise<DetectedCode[]> {
        calls += 1;
        return [];
      },
    };
    const value = await waitForBarcode(
      detector,
      {} as ImageBitmapSource,
      () => calls >= 2,
      async () => {},
    );
    expect(value).toBeNull();
    expect(calls).toBe(2);
  });

  it('does not call the detector when already cancelled', async () => {
    const detector = { detect: () => Promise.reject(new Error('must not be called')) };
    expect(await waitForBarcode(detector, {} as ImageBitmapSource, () => true)).toBeNull();
  });
});
