import jsQR from 'jsqr';

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

export function createQrBarcodeDetector(): BarcodeDetectorLike | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  if (!ctor) return null;
  try {
    return new ctor({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

function runJsQrOnRegion(
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetW: number,
  targetH: number,
  canvas: HTMLCanvasElement,
): string | null {
  if (sw <= 0 || sh <= 0 || targetW <= 0 || targetH <= 0) return null;
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, targetW, targetH);
  const imgData = ctx.getImageData(0, 0, targetW, targetH);
  const code = jsQR(imgData.data, imgData.width, imgData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return code?.data?.trim() || null;
}

/**
 * Hybrid QR decoder combining hardware BarcodeDetector (when available)
 * and dual-pass jsQR (high-res center square ROI + scaled full frame) for
 * reliable detection on dense URL QR codes and screen glare.
 */
export async function decodeQrFromVideoFrame(
  video: HTMLVideoElement,
  workCanvas: HTMLCanvasElement,
  barcodeDetector: BarcodeDetectorLike | null,
): Promise<string | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0 || video.readyState < 2) return null;

  // 1. Hardware-accelerated native BarcodeDetector first
  if (barcodeDetector) {
    try {
      const detected = await barcodeDetector.detect(video);
      for (const item of detected) {
        const val = item.rawValue?.trim();
        if (val) return val;
      }
    } catch {
      // Fall through cleanly to jsQR passes
    }
  }

  // 2. High-res center square ROI (keeps small dense QR modules sharp)
  const minDim = Math.min(vw, vh);
  const cropSide = Math.max(1, Math.round(minDim * 0.72));
  const cropX = Math.max(0, Math.round((vw - cropSide) / 2));
  const cropY = Math.max(0, Math.round((vh - cropSide) / 2));
  const roiTarget = Math.min(920, cropSide);
  const centerHit = runJsQrOnRegion(
    video,
    cropX,
    cropY,
    cropSide,
    cropSide,
    roiTarget,
    roiTarget,
    workCanvas,
  );
  if (centerHit) return centerHit;

  // 3. Full frame pass (handles off-center or tilted QR codes)
  const fullScale = Math.min(1, 800 / Math.max(vw, vh));
  const fullW = Math.max(1, Math.round(vw * fullScale));
  const fullH = Math.max(1, Math.round(vh * fullScale));
  return runJsQrOnRegion(video, 0, 0, vw, vh, fullW, fullH, workCanvas);
}

/**
 * Configures inline/muted flags required by iOS WebKit before or after stream acquisition.
 */
export function primeInlineVideoElement(video: HTMLVideoElement): void {
  video.muted = true;
  video.defaultMuted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('muted', '');
}

/**
 * Attaches a MediaStream to a mounted <video> element and ensures playback starts
 * reliably on the first tap on iOS Safari / WebKit browsers.
 */
export async function attachStreamAndPlay(
  video: HTMLVideoElement,
  stream: MediaStream,
): Promise<void> {
  primeInlineVideoElement(video);
  video.srcObject = stream;

  const tryPlay = async () => {
    try {
      await video.play();
    } catch {
      // Retry on metadata/canplay if first call fires before frames are ready
    }
  };

  await tryPlay();

  if (video.paused || video.readyState < 2 || video.videoWidth === 0) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener('loadedmetadata', onReady);
        video.removeEventListener('canplay', onReady);
        window.clearTimeout(fallbackTimer);
        resolve();
      };
      const onReady = () => {
        void tryPlay().finally(done);
      };
      const fallbackTimer = window.setTimeout(() => {
        void tryPlay().finally(done);
      }, 280);
      video.addEventListener('loadedmetadata', onReady, { once: true });
      video.addEventListener('canplay', onReady, { once: true });
    });
  }
}

export async function openCameraStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('UNSUPPORTED_CAMERA');
  }

  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    },
    {
      video: { facingMode: 'environment' },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ];

  let lastErr: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('CAMERA_OPEN_FAILED');
}

export function formatCameraErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message === 'UNSUPPORTED_CAMERA') {
    return 'このブラウザではカメラを起動できません。下の「URL・コード手入力」をご利用ください。';
  }
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'カメラへのアクセスが拒否されました。ブラウザのカメラ権限を許可するか、下の「URL・コード手入力」をご利用ください。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '利用可能なカメラが見つかりませんでした。下の「URL・コード手入力」をご利用ください。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'カメラが他のアプリで使用中です。他アプリを閉じて再度お試しいただくか、「URL・コード手入力」をご利用ください。';
  }
  return 'カメラを起動できませんでした。権限設定をご確認いただくか、「URL・コード手入力」をご利用ください。';
}
