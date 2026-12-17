import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeDisplayProps {
  value: string;
  size?: number;
  label?: string;
  responsive?: boolean;
}

export async function generateQrPngDataUrl(value: string, size = 512): Promise<string> {
  return QRCode.toDataURL(value, {
    width: size,
    margin: 3,
    color: {
      dark: '#0d1b1b',
      light: '#ffffff',
    },
    errorCorrectionLevel: 'M',
  });
}

export function QrCodeDisplay({
  value,
  size = 240,
  label = '出席確認用QRコード',
  responsive = false,
}: QrCodeDisplayProps) {
  const [svgMarkup, setSvgMarkup] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    QRCode.toString(value, {
      type: 'svg',
      width: size,
      margin: 3,
      color: {
        dark: '#0d1b1b',
        light: '#ffffff',
      },
      errorCorrectionLevel: 'M',
    })
      .then((svg) => {
        if (!cancelled) setSvgMarkup(svg);
      })
      .catch(() => {
        if (!cancelled) setSvgMarkup('');
      });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (responsive) {
    return (
      <div
        className="h-full max-h-[min(74dvh,780px)] max-w-full w-auto aspect-square flex items-center justify-center bg-white border border-[color:color-mix(in_srgb,var(--ink)_14%,transparent)] rounded-2xl p-2.5 sm:p-4"
        role="img"
        aria-label={label}
        data-testid="qr-code-display"
      >
        {svgMarkup ? (
          <img
            src={`data:image/svg+xml;utf8,${encodeURIComponent(svgMarkup)}`}
            alt={label}
            className="w-full h-full object-contain block rounded-lg"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-xs text-[color:var(--moss)] bg-[color:var(--foam)] rounded-lg">
            QR生成中...
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="inline-flex items-center justify-center bg-white border border-[color:color-mix(in_srgb,var(--ink)_14%,transparent)] rounded-2xl p-3"
      role="img"
      aria-label={label}
      data-testid="qr-code-display"
    >
      {svgMarkup ? (
        <img
          src={`data:image/svg+xml;utf8,${encodeURIComponent(svgMarkup)}`}
          alt={label}
          width={size}
          height={size}
          className="block rounded-lg"
        />
      ) : (
        <div
          style={{ width: size, height: size }}
          className="flex items-center justify-center text-xs text-[color:var(--moss)] bg-[color:var(--foam)] rounded-lg"
        >
          QR生成中...
        </div>
      )}
    </div>
  );
}
