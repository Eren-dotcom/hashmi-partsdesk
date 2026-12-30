/**
 * Isolated app snippet — NOT wired into the Muse app.
 *
 * Lazy product thumbnail with CLS-safe sizing, a broken-image fallback chain
 * (real image -> placeholder, with no infinite onError loop), and srcset/sizes
 * for responsive delivery. Copy into the app's component library as needed.
 */

import * as React from "react";

export interface ProductImageProps {
  /** Image URL produced by the image-enrichment tool (or an existing image_url). */
  src: string;
  /** Alt text — always required for accessibility; use the part title. */
  alt: string;
  /** Intrinsic pixel dimensions (from the enrichment validation record). */
  width: number;
  height: number;
  /** Optional larger source for retina displays; defaults to 2x src. */
  src2x?: string;
  /** Optional class name for the wrapper. */
  className?: string;
}

const PLACEHOLDER_DATA_URI =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">' +
      '<rect width="400" height="300" fill="#e8e8e8"/>' +
      '<text x="50%" y="50%" font-family="sans-serif" font-size="16" fill="#999" text-anchor="middle" dominant-baseline="middle">No image available</text>' +
      "</svg>",
  );

export function ProductImage(props: ProductImageProps): React.ReactElement {
  const { src, alt, width, height, src2x, className } = props;

  // Fallback chain: real image -> inline SVG placeholder. We flip `failed`
  // exactly once; onError on the placeholder itself does nothing, so there is
  // no infinite loop even if the placeholder data URI is unavailable.
  const [failed, setFailed] = React.useState<boolean>(false);

  if (failed || !src) {
    return (
      <div
        className={className}
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: `${width} / ${height}`,
          backgroundColor: "#e8e8e8",
        }}
      >
        <img
          src={PLACEHOLDER_DATA_URI}
          alt={alt}
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
          // The placeholder is inline; never retry the failed remote URL.
          onError={(): void => undefined}
        />
      </div>
    );
  }

  const sizes = "(max-width: 600px) 50vw, (max-width: 1200px) 33vw, 25vw";
  const sources: React.ReactNode[] = [
    <source key="1x" media="(max-width: 600px)" srcSet={src} sizes={sizes} />,
    <source key="2x" media="(min-width: 601px)" srcSet={src2x ?? src} sizes={sizes} />,
  ];

  return (
    <div
      className={className}
      style={{
        position: "relative",
        width: "100%",
        // CLS-safe: reserve space from the known intrinsic aspect ratio.
        aspectRatio: `${width} / ${height}`,
      }}
    >
      <picture>
        {sources}
        <img
          src={src}
          alt={alt}
          width={width}
          height={height}
          // Lazy + async decoding keep the main thread free on long pages.
          loading="lazy"
          decoding="async"
          sizes={sizes}
          onError={(): void => setFailed(true)}
        />
      </picture>
    </div>
  );
}
